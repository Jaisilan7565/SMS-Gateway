import logger from '../utils/logger.js';

const BREVO_URL = 'https://api.brevo.com/v3/smtp/email';

class EmailService {
  isConfigured() {
    return Boolean(process.env.BREVO_API_KEY && process.env.BREVO_SENDER_EMAIL);
  }

  async send({ to, subject, html, text }) {
    const response = await fetch(BREVO_URL, {
      method: 'POST',
      headers: {
        'api-key': process.env.BREVO_API_KEY,
        'content-type': 'application/json',
        accept: 'application/json'
      },
      body: JSON.stringify({
        sender: {
          email: process.env.BREVO_SENDER_EMAIL,
          name: process.env.BREVO_SENDER_NAME || 'SMS Gateway'
        },
        to: [{ email: to }],
        subject,
        htmlContent: html,
        textContent: text
      }),
      signal: AbortSignal.timeout(15000)
    });

    if (!response.ok) {
      // Brevo explains the cause here, e.g. unverified sender or blocked IP
      const detail = (await response.text()).slice(0, 300);
      throw new Error(`Brevo rejected the email (${response.status}): ${detail}`);
    }
    logger.info('Email accepted by Brevo');
  }

  async sendPasswordReset({ to, link, minutes }) {
    await this.send({
      to,
      subject: 'Reset your SMS Gateway password',
      text: `Someone asked to reset your SMS Gateway password.\n\nOpen this link within ${minutes} minutes to choose a new one:\n${link}\n\nAfter the reset, every device is signed out, including the gateway phone. Sign in again on the phone to resume SMS uploads.\n\nIf this was not you, ignore this email. Your password has not changed.`,
      html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;color:#1a1a1a">
<h2>Reset your password</h2>
<p>Someone asked to reset your SMS Gateway password. This link works once, for ${minutes} minutes.</p>
<p><a href="${link}" style="display:inline-block;background:#0f3d26;color:#fff;padding:12px 22px;border-radius:24px;text-decoration:none">Choose a new password</a></p>
<p>After the reset, every device is signed out, including the gateway phone. Sign in again on the phone to resume SMS uploads.</p>
<p style="color:#666;font-size:13px">If this was not you, ignore this email. Your password has not changed.</p>
</div>`
    });
  }
}

export default new EmailService();
