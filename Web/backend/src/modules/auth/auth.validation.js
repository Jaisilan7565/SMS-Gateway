import Joi from 'joi';

export const adminLoginSchema = {
  body: Joi.object({
    email: Joi.string().email().required().messages({
      'string.email': 'Please provide a valid email address',
      'any.required': 'Email is required'
    }),
    password: Joi.string().required().messages({
      'any.required': 'Password is required'
    })
  })
};

export const mobileRegisterSchema = {
  body: Joi.object({
    email: Joi.string().email().required(),
    password: Joi.string().min(6).required().messages({
      'string.min': 'Password must be at least 6 characters long'
    }),
    fullName: Joi.string().allow('', null).optional()
  })
};

export const mobileLoginSchema = {
  body: Joi.object({
    email: Joi.string().email().required(),
    password: Joi.string().required()
  })
};

export const googleOAuthSchema = {
  body: Joi.object({
    idToken: Joi.string().required()
  })
};

export const forgotPasswordSchema = {
  body: Joi.object({
    email: Joi.string().email().required()
  })
};

export const resetPasswordSchema = {
  body: Joi.object({
    token: Joi.string().hex().length(64).required().messages({
      '*': 'This reset link is not valid'
    }),
    // bcrypt ignores everything after 72 bytes
    password: Joi.string().min(8).max(72, 'utf8').required().messages({
      'string.min': 'Password must be at least 8 characters long',
      'string.max': 'Password is too long'
    })
  })
};
