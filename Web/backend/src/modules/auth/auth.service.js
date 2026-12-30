import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { OAuth2Client } from 'google-auth-library';
import User from '../../models/User.js';
import AuditLog from '../../models/AuditLog.js';
import ApiError from '../../utils/apiError.js';
import logger from '../../utils/logger.js';
import emailService from '../../services/email.service.js';
import { disconnectUser } from '../../services/socket.service.js';
import { ROLES, AUTH_PROVIDERS } from '../../constants/roles.js';
import { AUDIT_ACTIONS } from '../../constants/statuses.js';

const googleClient = new OAuth2Client();

const RESET_LINK_MINUTES = 30;
const RESET_COOLDOWN_MS = 2 * 60 * 1000;
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

class AuthService {
  generateTokens(user) {
    const payload = {
      id: user._id,
      email: user.email,
      role: user.role
    };

    // Mobile gateway devices run 24/7 as dedicated infrastructure and require long-lived tokens
    const isMobile = user.role === ROLES.MOBILE_USER;
    const accessExpiresIn = isMobile ? (process.env.JWT_MOBILE_EXPIRES_IN || '90d') : (process.env.JWT_EXPIRES_IN || '1d');
    const refreshExpiresIn = isMobile ? (process.env.JWT_MOBILE_REFRESH_EXPIRES_IN || '365d') : (process.env.JWT_REFRESH_EXPIRES_IN || '7d');

    const accessToken = jwt.sign(
      payload,
      process.env.JWT_SECRET || 'techglora_jwt_secret_dev_key_32chars_minimum_2026!',
      { expiresIn: accessExpiresIn }
    );

    const refreshToken = jwt.sign(
      payload,
      process.env.JWT_REFRESH_SECRET || 'techglora_jwt_refresh_dev_key_32chars_minimum_2026!',
      { expiresIn: refreshExpiresIn }
    );

    return { accessToken, refreshToken };
  }

  async adminLogin({ email, password, ipAddress, userAgent }) {
    const user = await User.findOne({ email: email.toLowerCase() });
    if (!user || user.role !== ROLES.ADMIN) {
      throw ApiError.unauthorized('Invalid email or password');
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      throw ApiError.unauthorized('Invalid email or password');
    }

    if (!user.isActive) {
      throw ApiError.forbidden('This administrator account has been deactivated');
    }

    user.lastLoginAt = new Date();
    await user.save();

    await AuditLog.create({
      performedBy: user._id,
      action: AUDIT_ACTIONS.ADMIN_LOGIN,
      targetModel: 'User',
      targetId: user._id,
      ipAddress,
      userAgent
    });

    const tokens = this.generateTokens(user);
    return {
      user: {
        id: user._id,
        email: user.email,
        fullName: user.fullName,
        role: user.role
      },
      ...tokens
    };
  }

  async mobileRegister({ email, password, fullName, ipAddress, userAgent }) {
    const existing = await User.findOne({ email: email.toLowerCase() });
    if (existing) {
      throw ApiError.conflict('An account with this email address already exists');
    }

    const passwordHash = await User.hashPassword(password);
    const user = await User.create({
      email: email.toLowerCase(),
      passwordHash,
      fullName: fullName || '',
      role: ROLES.MOBILE_USER,
      authProvider: AUTH_PROVIDERS.LOCAL
    });

    await AuditLog.create({
      performedBy: user._id,
      action: AUDIT_ACTIONS.MOBILE_REGISTER,
      targetModel: 'User',
      targetId: user._id,
      ipAddress,
      userAgent
    });

    const tokens = this.generateTokens(user);
    return {
      user: {
        id: user._id,
        email: user.email,
        fullName: user.fullName,
        role: user.role
      },
      ...tokens
    };
  }

  async mobileLogin({ email, password, ipAddress, userAgent }) {
    const user = await User.findOne({ email: email.toLowerCase() });
    if (!user || user.role !== ROLES.MOBILE_USER) {
      throw ApiError.unauthorized('Invalid email or password');
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      throw ApiError.unauthorized('Invalid email or password');
    }

    if (!user.isActive) {
      throw ApiError.forbidden('This user account has been deactivated');
    }

    user.lastLoginAt = new Date();
    await user.save();

    await AuditLog.create({
      performedBy: user._id,
      action: AUDIT_ACTIONS.MOBILE_LOGIN,
      targetModel: 'User',
      targetId: user._id,
      ipAddress,
      userAgent
    });

    const tokens = this.generateTokens(user);
    return {
      user: {
        id: user._id,
        email: user.email,
        fullName: user.fullName,
        role: user.role
      },
      ...tokens
    };
  }

  async mobileGoogleOAuth({ idToken, ipAddress, userAgent }) {
    const audience = process.env.GOOGLE_CLIENT_ID;
    if (!audience || audience.startsWith('your-google-client-id')) {
      throw new ApiError(503, 'Google sign-in is not available. Please use email and password.');
    }

    // Only a token signed by Google for this app proves who the caller is
    let payload;
    try {
      const ticket = await googleClient.verifyIdToken({ idToken, audience });
      payload = ticket.getPayload();
    } catch (err) {
      logger.warn(`Google token rejected: ${err.message}`);
    }
    if (!payload?.sub || !payload.email || !payload.email_verified) {
      throw ApiError.unauthorized('Unable to verify Google account credentials. Please try again.');
    }

    const email = payload.email.toLowerCase();
    let user = await User.findOne({ email });
    if (!user) {
      user = await User.create({
        email,
        fullName: payload.name,
        role: ROLES.MOBILE_USER,
        authProvider: AUTH_PROVIDERS.GOOGLE,
        googleId: payload.sub,
        avatarUrl: payload.picture
      });
    } else {
      // This endpoint must never hand out an administrator session
      if (user.role !== ROLES.MOBILE_USER || (user.googleId && user.googleId !== payload.sub)) {
        throw ApiError.unauthorized('Unable to verify Google account credentials. Please try again.');
      }
      if (!user.isActive) {
        throw ApiError.forbidden('This user account has been deactivated');
      }
      user.lastLoginAt = new Date();
      if (!user.googleId) user.googleId = payload.sub;
      await user.save();
    }

    await AuditLog.create({
      performedBy: user._id,
      action: AUDIT_ACTIONS.MOBILE_LOGIN,
      targetModel: 'User',
      targetId: user._id,
      metadata: { method: 'google_oauth' },
      ipAddress,
      userAgent
    });

    const tokens = this.generateTokens(user);
    return {
      user: {
        id: user._id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        avatarUrl: user.avatarUrl
      },
      ...tokens
    };
  }

  async refreshToken(refreshToken) {
    if (!refreshToken) {
      throw ApiError.unauthorized('Refresh token is required');
    }

    try {
      const decoded = jwt.verify(
        refreshToken,
        process.env.JWT_REFRESH_SECRET || 'techglora_jwt_refresh_dev_key_32chars_minimum_2026!'
      );

      const user = await User.findById(decoded.id);
      if (!user || !user.isActive || user.isTokenRevoked(decoded.iat)) {
        throw ApiError.unauthorized('User session is invalid');
      }

      return this.generateTokens(user);
    } catch (err) {
      throw ApiError.unauthorized('Invalid or expired refresh token');
    }
  }

  assertPasswordResetConfigured() {
    if (!emailService.isConfigured() || !process.env.FRONTEND_URL) {
      throw new ApiError(503, 'Password reset by email is not set up on this server yet.');
    }
  }

  /**
   * Emails a single-use reset link. Does nothing for unknown accounts; the caller must
   * give the same answer either way so that accounts cannot be discovered.
   */
  async requestPasswordReset({ email, ipAddress, userAgent }) {
    const token = crypto.randomBytes(32).toString('hex');
    const now = new Date();

    // Atomic cooldown: repeated requests cannot flood the mailbox
    const user = await User.findOneAndUpdate(
      {
        email: email.toLowerCase(),
        isActive: true,
        $or: [
          { resetRequestedAt: null },
          { resetRequestedAt: { $lt: new Date(now.getTime() - RESET_COOLDOWN_MS) } }
        ]
      },
      {
        resetTokenHash: hashToken(token),
        resetTokenExpiresAt: new Date(now.getTime() + RESET_LINK_MINUTES * 60 * 1000),
        resetRequestedAt: now
      },
      { new: true }
    );
    if (!user) return;

    // The admin login may use a made-up address whose mailbox belongs to someone else,
    // so admin links only go to an address the owner has explicitly configured.
    const to = user.role === ROLES.ADMIN ? process.env.ADMIN_RECOVERY_EMAIL : user.email;
    if (!to) {
      logger.warn('Admin password reset requested, but ADMIN_RECOVERY_EMAIL is not set');
      await this._clearResetToken(user._id);
      return;
    }

    try {
      // The token is in the URL fragment, which browsers never send to a web server
      const link = `${process.env.FRONTEND_URL.replace(/\/+$/, '')}/#reset-password=${token}`;
      await emailService.sendPasswordReset({ to, link, minutes: RESET_LINK_MINUTES });
    } catch (err) {
      await this._clearResetToken(user._id);
      throw err;
    }

    await AuditLog.create({
      performedBy: user._id,
      action: AUDIT_ACTIONS.PASSWORD_RESET_REQUEST,
      targetModel: 'User',
      targetId: user._id,
      ipAddress,
      userAgent
    });
  }

  async _clearResetToken(userId) {
    await User.updateOne(
      { _id: userId },
      { $unset: { resetTokenHash: 1, resetTokenExpiresAt: 1, resetRequestedAt: 1 } }
    );
  }

  async resetPassword({ token, password, ipAddress, userAgent }) {
    const validLink = { resetTokenHash: hashToken(token), resetTokenExpiresAt: { $gt: new Date() }, isActive: true };
    const invalid = () => ApiError.badRequest('This reset link is invalid or has expired. Please request a new one.');
    if (!(await User.exists(validLink))) throw invalid();

    const passwordHash = await User.hashPassword(password);
    // Matching on the token again makes the link single-use even for simultaneous requests
    const user = await User.findOneAndUpdate(
      validLink,
      {
        $set: { passwordHash, passwordChangedAt: new Date() },
        $unset: { resetTokenHash: 1, resetTokenExpiresAt: 1, resetRequestedAt: 1 }
      },
      { new: true }
    );
    if (!user) throw invalid();
    disconnectUser(user._id);

    await AuditLog.create({
      performedBy: user._id,
      action: AUDIT_ACTIONS.PASSWORD_RESET,
      targetModel: 'User',
      targetId: user._id,
      ipAddress,
      userAgent
    });

    return { role: user.role };
  }
}

export default new AuthService();
