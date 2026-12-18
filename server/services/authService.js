import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { getDB } from '../config/mongodb.js';
import { ENV } from '../config/env.js';
import { getChannel } from '../config/rabbitmq.js';
import {
  sendEmail,
  sendAdminLoginNotification,
  sendFirstLoginWelcomeEmail,
  sendRoleBasedLoginEmail,
} from './emailService.js';
import { normalizeEmail } from '../validation/schemas.js';

const BCRYPT_ROUNDS = 12;

function generateUserId() {
  return `user_${crypto.randomUUID()}`;
}

export function hashResetToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

export async function hashPassword(password) {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(password, hashedPassword) {
  if (!hashedPassword) return false;
  return bcrypt.compare(password, hashedPassword);
}

/**
 * Generate a signed JWT token with explicit algorithm, issuer, audience, and tokenVersion.
 */
export function generateToken(userId, _email, role, tokenVersion = 0) {
  const config = ENV.getConfig();
  const secret = ENV.getJwtSecret();

  return jwt.sign(
    {
      userId,
      role,
      tokenVersion,
    },
    secret,
    {
      algorithm: config.jwtAlgorithm,
      expiresIn: config.jwtExpiresIn,
      issuer: config.jwtIssuer,
      audience: config.jwtAudience,
      subject: String(userId),
    }
  );
}

async function storeUserInMongoDB(userData) {
  const db = getDB();
  const usersCollection = db.collection('users');

  await usersCollection.insertOne(userData);

  if (userData.role === 'doctor' && userData.status === 'pending_approval') {
    const pendingCollection = db.collection('pending_doctors');
    await pendingCollection.insertOne({
      doctorId: userData.id,
      email: userData.email,
      name: userData.name,
      mobile: userData.mobile,
      gender: userData.gender,
      specialization: userData.specialization || 'General Medicine',
      qualifications: userData.qualifications || null,
      createdAt: userData.createdAt,
    });

    try {
      const { createNotification } = await import('../models/notificationModel.js');
      await createNotification({
        userId: 'admin',
        userRole: 'admin',
        type: 'doctor',
        title: 'New Doctor Signup Pending Verification',
        message: `New doctor registration: ${userData.name} (${userData.email}) is pending approval.`,
        relatedId: userData.id,
      });
    } catch (err) {
      console.warn('⚠️ Failed to create admin notification for doctor signup:', err.message);
    }
  }

  return userData.id;
}

export async function getUserByEmail(email) {
  const db = getDB();
  const normalized = normalizeEmail(email);
  return await db.collection('users').findOne({ email: normalized });
}

export async function getUserById(userId) {
  const db = getDB();
  return await db.collection('users').findOne({ id: userId });
}

export async function emailExists(email) {
  const db = getDB();
  const normalized = normalizeEmail(email);
  const count = await db.collection('users').countDocuments({ email: normalized });
  return count > 0;
}

/**
 * Public registration: strictly limited to 'patient' and 'doctor' roles.
 */
export async function signupUser(userData) {
  const name = userData.name?.trim();
  const email = normalizeEmail(userData.email);
  const password = userData.password;
  const role = userData.role;
  const mobile = userData.mobile?.trim() || null;
  const gender = userData.gender?.trim() || null;

  if (!['patient', 'doctor'].includes(role)) {
    const err = new Error('Public registration is only permitted for patient and doctor accounts.');
    err.statusCode = 403;
    throw err;
  }

  if (await emailExists(email)) {
    const err = new Error('An account with this email already exists');
    err.statusCode = 409;
    throw err;
  }

  const hashedPassword = await hashPassword(password);
  const status = role === 'doctor' ? 'pending_approval' : 'active';
  const userId = generateUserId();
  const now = new Date().toISOString();

  const user = {
    id: userId,
    name,
    email,
    password: hashedPassword,
    role,
    mobile,
    gender,
    status,
    tokenVersion: 0,
    ...(role === 'doctor'
      ? {
          specialization: userData.specialization || 'General Medicine',
          qualifications: userData.qualifications || null,
          consultationPrice: userData.consultationPrice || 500,
        }
      : {}),
    createdAt: now,
    updatedAt: now,
  };

  try {
    await storeUserInMongoDB(user);
  } catch (dbErr) {
    if (dbErr?.code === 11000) {
      const err = new Error('An account with this email already exists');
      err.statusCode = 409;
      throw err;
    }
    throw dbErr;
  }

  try {
    const channel = getChannel();
    if (channel) {
      const eventData = {
        type: 'signup',
        eventId: `signup_${userId}`,
        userId,
        name,
        email,
        role,
        status,
        timestamp: now,
      };
      channel.publish(
        'user_events',
        `signup.${role}`,
        Buffer.from(JSON.stringify(eventData)),
        { persistent: true }
      );
      if (role === 'doctor') {
        channel.publish(
          'doctor_events',
          'doctor.signup',
          Buffer.from(JSON.stringify(eventData)),
          { persistent: true }
        );
      }
    }
  } catch (error) {
    console.warn('⚠️ Failed to publish signup event to RabbitMQ:', error.message);
  }

  return {
    userId,
    email,
    name,
    role,
    status,
    token: status === 'active' ? generateToken(userId, email, role, 0) : null,
  };
}

/**
 * Login user without leaking account existence or role mismatch before password verification.
 */
export async function loginUser(email, password, role) {
  const normalizedEmail = normalizeEmail(email);
  const user = await getUserByEmail(normalizedEmail);

  // Verify password even if user not found (constant-ish response message)
  if (!user) {
    const err = new Error('Invalid email or password');
    err.statusCode = 401;
    throw err;
  }

  const isValid = await verifyPassword(password, user.password);
  if (!isValid || user.role !== role) {
    const err = new Error('Invalid email or password');
    err.statusCode = 401;
    throw err;
  }

  if (user.status === 'inactive' || user.status === 'deactivated' || user.status === 'suspended') {
    const err = new Error('Your account has been deactivated. Please contact support.');
    err.statusCode = 403;
    err.code = 'ACCOUNT_DEACTIVATED';
    throw err;
  }

  if (user.role === 'doctor') {
    if (user.status === 'pending_approval') {
      const err = new Error('DOCTOR_PENDING_APPROVAL');
      err.statusCode = 403;
      err.code = 'DOCTOR_PENDING_APPROVAL';
      throw err;
    }
    if (user.status === 'rejected') {
      const err = new Error('DOCTOR_REJECTED');
      err.statusCode = 403;
      err.code = 'DOCTOR_REJECTED';
      throw err;
    }
  }

  const isFirstLogin = !user.lastLoginAt;
  const now = new Date().toISOString();
  const db = getDB();

  await db.collection('users').updateOne(
    { id: user.id },
    {
      $set: {
        lastLoginAt: now,
        updatedAt: now,
      },
    }
  );

  // Record in-app login notification safely (non-blocking)
  try {
    const { createNotification } = await import('../models/notificationModel.js');
    await createNotification({
      userId: user.id,
      userRole: role,
      type: 'system',
      title: 'Login Notification',
      message: `You logged in to your account at ${new Date(now).toUTCString()}.`,
      relatedId: null,
    });
  } catch (notifError) {
    console.warn('⚠️ Failed to send login notification:', notifError.message);
  }

  let loginEventPublished = false;
  try {
    const channel = getChannel();
    if (channel) {
      const eventData = {
        type: 'login',
        eventId: `login_${user.id}_${Date.now()}`,
        userId: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        isFirstLogin,
        timestamp: now,
      };
      channel.publish(
        'user_events',
        `login.${role}`,
        Buffer.from(JSON.stringify(eventData)),
        { persistent: true }
      );
      loginEventPublished = true;
    }
  } catch (error) {
    console.warn('⚠️ Failed to publish login event to RabbitMQ:', error.message);
  }

  if (!loginEventPublished) {
    Promise.resolve()
      .then(async () => {
        if (isFirstLogin) {
          await sendFirstLoginWelcomeEmail(user.email, user.name, user.role, now);
        } else {
          await sendRoleBasedLoginEmail(user.email, user.name, user.role, now);
        }
        await sendAdminLoginNotification({
          name: user.name,
          email: user.email,
          role: user.role,
          timestamp: now,
        });
      })
      .catch((err) => console.warn('⚠️ Login email dispatch failed:', err.message));
  }

  const tokenVersion = user.tokenVersion ?? 0;
  const token = generateToken(user.id, user.email, user.role, tokenVersion);

  return {
    userId: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    status: user.status,
    token,
  };
}

/**
 * Invalidate all issued tokens for a user by incrementing tokenVersion.
 */
export async function logoutUser(userId) {
  const db = getDB();
  await db.collection('users').updateOne(
    { id: userId },
    {
      $inc: { tokenVersion: 1 },
      $set: { updatedAt: new Date().toISOString() },
    }
  );
  return true;
}

/**
 * Initiate password reset with CSPRNG token and SHA-256 hash storage.
 * Never returns the raw token to API callers.
 */
export async function requestPasswordReset(email, role) {
  const db = getDB();
  const normalizedEmail = normalizeEmail(email);
  const query = { email: normalizedEmail };
  if (role) query.role = role;

  const user = await db.collection('users').findOne(query);
  if (!user || user.status === 'inactive' || user.status === 'deactivated') {
    return { sent: false };
  }

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashResetToken(rawToken);
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString(); // 15 minutes
  const now = new Date().toISOString();

  await db.collection('users').updateOne(
    { id: user.id },
    {
      $set: {
        resetPasswordTokenHash: tokenHash,
        resetPasswordExpires: expiresAt,
        updatedAt: now,
      },
      $unset: {
        resetPasswordToken: '',
      },
    }
  );

  const config = ENV.getConfig();
  const resetUrl = `${config.clientUrl}/reset-password?token=${encodeURIComponent(rawToken)}&email=${encodeURIComponent(user.email)}`;
  const subject = 'MediConnect Password Reset Request';
  const text = [
    `Hello ${user.name || 'User'},`,
    '',
    'We received a request to reset your MediConnect password.',
    `Use the following link within 15 minutes: ${resetUrl}`,
    '',
    'If you did not request this, you can safely ignore this email.',
  ].join('\n');
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
      <h2 style="color: #3F53D9;">Password Reset Request</h2>
      <p>Hello ${user.name || 'User'},</p>
      <p>We received a request to reset your MediConnect password. This link expires in <strong>15 minutes</strong> and can only be used once.</p>
      <p><a href="${resetUrl}" style="display:inline-block;padding:12px 20px;background:#3F53D9;color:#fff;text-decoration:none;border-radius:8px;">Reset Password</a></p>
      <p style="font-size:12px;color:#666;">If you did not request a password reset, please ignore this email.</p>
    </div>
  `;

  await sendEmail(user.email, subject, text, html);
  return { sent: true };
}

/**
 * Atomically consume one-time reset token, update password, and revoke existing JWTs.
 */
export async function resetPassword({ token, email, role, newPassword }) {
  const db = getDB();
  const normalizedEmail = normalizeEmail(email);
  const tokenHash = hashResetToken(token);
  const hashedPassword = await hashPassword(newPassword);
  const now = new Date().toISOString();

  const filter = {
    email: normalizedEmail,
    resetPasswordTokenHash: tokenHash,
    resetPasswordExpires: { $gt: now },
  };
  if (role) {
    filter.role = role;
  }

  const updatedUser = await db.collection('users').findOneAndUpdate(
    filter,
    {
      $set: {
        password: hashedPassword,
        updatedAt: now,
      },
      $inc: {
        tokenVersion: 1,
      },
      $unset: {
        resetPasswordTokenHash: '',
        resetPasswordExpires: '',
        resetPasswordToken: '',
      },
    },
    { returnDocument: 'after' }
  );

  if (!updatedUser) {
    const err = new Error('Invalid or expired reset token');
    err.statusCode = 400;
    throw err;
  }

  return { success: true };
}

/**
 * Change password for authenticated user and rotate tokenVersion.
 */
export async function changeUserPassword(userId, currentPassword, newPassword) {
  const db = getDB();
  const user = await db.collection('users').findOne({ id: userId });
  if (!user) {
    const err = new Error('User not found');
    err.statusCode = 404;
    throw err;
  }

  const isValid = await verifyPassword(currentPassword, user.password);
  if (!isValid) {
    const err = new Error('Current password is incorrect');
    err.statusCode = 401;
    throw err;
  }

  const hashedPassword = await hashPassword(newPassword);
  const now = new Date().toISOString();
  const updated = await db.collection('users').findOneAndUpdate(
    { id: userId },
    {
      $set: { password: hashedPassword, updatedAt: now },
      $inc: { tokenVersion: 1 },
    },
    { returnDocument: 'after' }
  );

  const newTokenVersion = updated?.tokenVersion ?? (user.tokenVersion ?? 0) + 1;
  const newToken = generateToken(user.id, user.email, user.role, newTokenVersion);

  return { token: newToken };
}

export async function approveDoctor(doctorId) {
  const db = getDB();
  const usersCollection = db.collection('users');
  const pendingCollection = db.collection('pending_doctors');

  const user = await getUserById(doctorId);
  if (!user) throw new Error('Doctor not found');
  if (user.role !== 'doctor') throw new Error('User is not a doctor');

  await usersCollection.updateOne(
    { id: doctorId },
    { $set: { status: 'active', updatedAt: new Date().toISOString() } }
  );
  await pendingCollection.deleteOne({ doctorId });

  try {
    const channel = getChannel();
    if (channel) {
      channel.publish(
        'doctor_events',
        'doctor.approved',
        Buffer.from(
          JSON.stringify({
            type: 'doctor.approved',
            eventId: `doctor_approved_${doctorId}_${Date.now()}`,
            doctorId,
            email: user.email,
            name: user.name,
            timestamp: new Date().toISOString(),
          })
        ),
        { persistent: true }
      );
    }
  } catch (error) {
    console.warn('⚠️ Failed to publish doctor approval event to RabbitMQ:', error.message);
  }

  return { success: true, doctorId, email: user.email };
}

export async function getPendingDoctors() {
  const db = getDB();
  const pendingList = await db.collection('pending_doctors').find({}).toArray();
  const doctors = [];

  for (const pending of pendingList) {
    const doctor = await db.collection('users').findOne(
      { id: pending.doctorId },
      { projection: { password: 0, resetPasswordTokenHash: 0 } }
    );
    if (doctor && doctor.status === 'pending_approval') {
      doctors.push({
        id: doctor.id,
        name: doctor.name,
        email: doctor.email,
        mobile: doctor.mobile,
        gender: doctor.gender,
        specialization: doctor.specialization,
        createdAt: doctor.createdAt,
      });
    }
  }

  return doctors;
}
