import express from 'express';
import rateLimit from 'express-rate-limit';
import {
  signupUser,
  loginUser,
  logoutUser,
  requestPasswordReset,
  resetPassword,
  changeUserPassword,
} from '../services/authService.js';
import { authenticateToken } from '../middleware/authMiddleware.js';
import { validateBody } from '../middleware/validate.js';
import {
  signupSchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  changePasswordSchema,
} from '../validation/schemas.js';

const router = express.Router();

const isTestEnv = process.env.NODE_ENV === 'test';

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTestEnv ? 1000 : 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many login attempts. Please try again later.' },
});

const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: isTestEnv ? 1000 : 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many registration attempts. Please try again later.' },
});

const passwordResetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTestEnv ? 1000 : 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many password reset attempts. Please try again later.' },
});

// Public Registration (patient and doctor only)
router.post('/signup', signupLimiter, validateBody(signupSchema), async (req, res) => {
  try {
    const result = await signupUser(req.body);
    res.status(201).json({
      success: true,
      message:
        req.body.role === 'doctor'
          ? 'Account created. Awaiting admin approval.'
          : 'Account created successfully.',
      data: result,
    });
  } catch (error) {
    const status = error.statusCode || 400;
    res.status(status).json({
      success: false,
      message: error.message || 'Signup failed',
    });
  }
});

// Login
router.post('/login', loginLimiter, validateBody(loginSchema), async (req, res) => {
  try {
    const { email, password, role } = req.body;
    const result = await loginUser(email, password, role);

    res.json({
      success: true,
      message: 'Login successful',
      data: result,
    });
  } catch (error) {
    if (error.code === 'DOCTOR_PENDING_APPROVAL' || error.message === 'DOCTOR_PENDING_APPROVAL') {
      return res.status(403).json({
        success: false,
        code: 'DOCTOR_PENDING_APPROVAL',
        message: 'Your doctor account is awaiting admin approval. You will receive an email once approved.',
      });
    }

    if (error.code === 'DOCTOR_REJECTED' || error.message === 'DOCTOR_REJECTED') {
      return res.status(403).json({
        success: false,
        code: 'DOCTOR_REJECTED',
        message: 'Your doctor account was not approved. Please contact support.',
      });
    }

    if (error.code === 'ACCOUNT_DEACTIVATED') {
      return res.status(403).json({
        success: false,
        code: 'ACCOUNT_DEACTIVATED',
        message: error.message,
      });
    }

    res.status(error.statusCode || 401).json({
      success: false,
      message: error.message || 'Invalid email or password',
    });
  }
});

// Current authenticated user session check
router.get('/me', authenticateToken, (req, res) => {
  res.json({
    success: true,
    data: {
      userId: req.user.userId,
      email: req.user.email,
      name: req.user.name,
      role: req.user.role,
      status: req.user.status,
    },
  });
});

// Logout (revokes existing tokens by bumping tokenVersion)
router.post('/logout', authenticateToken, async (req, res) => {
  try {
    await logoutUser(req.user.userId);
    res.json({
      success: true,
      message: 'Logged out successfully',
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to log out',
    });
  }
});

// Authenticated password change (for any role)
router.put('/change-password', authenticateToken, validateBody(changePasswordSchema), async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    const result = await changeUserPassword(req.user.userId, currentPassword, newPassword);
    res.json({
      success: true,
      message: 'Password changed successfully',
      data: result,
    });
  } catch (error) {
    res.status(error.statusCode || 400).json({
      success: false,
      message: error.message || 'Failed to change password',
    });
  }
});

// Forgot password (never leaks existence or raw token)
router.post('/forgot-password', passwordResetLimiter, validateBody(forgotPasswordSchema), async (req, res) => {
  try {
    const { email, role } = req.body;
    await requestPasswordReset(email, role);

    res.json({
      success: true,
      message: 'If an account with that email exists, password reset instructions have been sent.',
    });
  } catch (error) {
    console.error('Forgot password error:', error.message);
    res.status(500).json({
      success: false,
      message: 'Failed to process password reset request',
    });
  }
});

// Reset password (one-time token, atomically invalidated)
router.post('/reset-password', passwordResetLimiter, validateBody(resetPasswordSchema), async (req, res) => {
  try {
    const { token, newPassword, email, role } = req.body;
    await resetPassword({ token, newPassword, email, role });

    res.json({
      success: true,
      message: 'Password reset successfully. You can now login with your new password.',
    });
  } catch (error) {
    res.status(error.statusCode || 400).json({
      success: false,
      message: error.message || 'Invalid or expired reset token',
    });
  }
});

export default router;
