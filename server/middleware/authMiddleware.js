import jwt from 'jsonwebtoken';
import { getDB } from '../config/mongodb.js';
import { ENV } from '../config/env.js';

/**
 * Verify JWT token, validate algorithm & claims, and verify active account & tokenVersion in DB.
 */
export async function authenticateToken(req, res, next) {
  try {
    const authHeader = req.headers['authorization'];
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        message: 'Access token required',
      });
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Access token required',
      });
    }

    const config = ENV.getConfig();
    const secret = ENV.getJwtSecret();

    const decoded = jwt.verify(token, secret, {
      algorithms: [config.jwtAlgorithm],
      issuer: config.jwtIssuer,
      audience: config.jwtAudience,
    });

    if (!decoded || typeof decoded !== 'object' || !decoded.userId || !decoded.role) {
      return res.status(401).json({
        success: false,
        message: 'Invalid token claims',
      });
    }

    const db = getDB();
    const user = await db.collection('users').findOne(
      { id: decoded.userId },
      { projection: { password: 0, resetPasswordTokenHash: 0 } }
    );

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'User not found',
      });
    }

    // Check token revocation version
    const currentVersion = user.tokenVersion ?? 0;
    const tokenVersion = decoded.tokenVersion ?? 0;
    if (tokenVersion !== currentVersion) {
      return res.status(401).json({
        success: false,
        message: 'Token has been revoked. Please log in again.',
      });
    }

    // Check current account status
    if (user.status === 'inactive' || user.status === 'deactivated' || user.status === 'suspended') {
      return res.status(403).json({
        success: false,
        message: 'Account is deactivated. Please contact support.',
      });
    }

    if (user.role === 'doctor' && user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message:
          user.status === 'rejected'
            ? 'Doctor account was not approved'
            : 'Doctor account pending approval',
      });
    }

    if (user.status && user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Account is not active',
      });
    }

    req.user = {
      userId: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      status: user.status,
      tokenVersion: currentVersion,
    };

    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({
        success: false,
        message: 'Token expired',
      });
    }
    if (error.name === 'JsonWebTokenError' || error.name === 'NotBeforeError') {
      return res.status(401).json({
        success: false,
        message: 'Invalid token',
      });
    }
    return res.status(500).json({
      success: false,
      message: 'Authentication error',
    });
  }
}

/**
 * Role-based access control middleware.
 */
export function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required',
      });
    }

    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied. Insufficient permissions.',
      });
    }

    if (req.user.role === 'doctor' && req.user.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: 'Doctor account pending approval',
      });
    }

    next();
  };
}

export const requireAdmin = [authenticateToken, requireRole('admin')];
export const requireActiveDoctor = [authenticateToken, requireRole('doctor')];
export const requirePatient = [authenticateToken, requireRole('patient')];
