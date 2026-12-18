import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { setupTestDb, clearTestCollections, teardownTestDb, seedTestUser } from './testHelper.js';
import { app } from '../server/server.js';
import { ENV } from '../server/config/env.js';
import { hashResetToken } from '../server/services/authService.js';
import { getDB } from '../server/config/mongodb.js';

describe('Authentication & JWT Security', () => {
  beforeAll(async () => {
    await setupTestDb();
  });

  beforeEach(async () => {
    await clearTestCollections();
  });

  afterAll(async () => {
    await teardownTestDb();
  });

  it('registers a patient with valid strong password and normalized email', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      name: 'Alice Patient',
      email: '  Alice.Test@Example.COM ',
      password: 'Password123',
      role: 'patient',
      mobile: '9876543210',
      gender: 'female',
    });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.email).toBe('alice.test@example.com');
    expect(res.body.data.role).toBe('patient');
    expect(res.body.data.token).toBeTruthy();
  });

  it('registers a doctor in pending_approval state without issuing an active token', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      name: 'Dr. Bob',
      email: 'dr.bob@example.com',
      password: 'Password123',
      role: 'doctor',
    });

    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('pending_approval');
    expect(res.body.data.token).toBeNull();
  });

  it('rejects duplicate email registration', async () => {
    await seedTestUser({ email: 'dup@example.com' });

    const res = await request(app).post('/api/auth/signup').send({
      name: 'Another User',
      email: 'DUP@example.com',
      password: 'Password123',
      role: 'patient',
    });

    expect(res.status).toBe(409);
    expect(res.body.success).toBe(false);
  });

  it('rejects invalid roles and administrator self-registration', async () => {
    const adminSignup = await request(app).post('/api/auth/signup').send({
      name: 'Evil Admin',
      email: 'evil@example.com',
      password: 'Password123',
      role: 'admin',
    });
    expect(adminSignup.status).toBe(400);

    const invalidRole = await request(app).post('/api/auth/signup').send({
      name: 'Weird Role',
      email: 'weird@example.com',
      password: 'Password123',
      role: 'superadmin',
    });
    expect(invalidRole.status).toBe(400);
  });

  it('rejects weak passwords on signup', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      name: 'Weak Pass',
      email: 'weak@example.com',
      password: 'short',
      role: 'patient',
    });
    expect(res.status).toBe(400);
  });

  it('logs in with valid credentials and rejects wrong password/role uniformly', async () => {
    await seedTestUser({
      email: 'login@example.com',
      password: 'Password123',
      role: 'patient',
    });

    const ok = await request(app).post('/api/auth/login').send({
      email: 'LOGIN@example.com',
      password: 'Password123',
      role: 'patient',
    });
    expect(ok.status).toBe(200);
    expect(ok.body.data.token).toBeTruthy();

    const wrongPass = await request(app).post('/api/auth/login').send({
      email: 'login@example.com',
      password: 'WrongPassword1',
      role: 'patient',
    });
    expect(wrongPass.status).toBe(401);

    const wrongRole = await request(app).post('/api/auth/login').send({
      email: 'login@example.com',
      password: 'Password123',
      role: 'admin',
    });
    expect(wrongRole.status).toBe(401);
    expect(wrongRole.body.message).toBe(wrongPass.body.message);
  });

  it('rejects expired JWTs and revoked tokens after logout', async () => {
    const { user, token } = await seedTestUser({ email: 'jwt@example.com', role: 'patient' });

    const expiredToken = jwt.sign(
      { userId: user.id, role: user.role, tokenVersion: 0 },
      ENV.getJwtSecret(),
      {
        algorithm: 'HS256',
        issuer: 'mediconnect-api',
        audience: 'mediconnect-client',
        expiresIn: -10,
      }
    );

    const expiredRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${expiredToken}`);
    expect(expiredRes.status).toBe(401);

    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${token}`);
    expect(logoutRes.status).toBe(200);

    const afterLogoutRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(afterLogoutRes.status).toBe(401);
  });

  it('fails fast in production when JWT_SECRET is missing or weak', () => {
    const origNodeEnv = process.env.NODE_ENV;
    const origSecret = process.env.JWT_SECRET;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.JWT_SECRET;
      expect(() => ENV.getJwtSecret()).toThrow();
      expect(() => ENV.validateEnv({ nodeEnv: 'production' })).toThrow();

      process.env.JWT_SECRET = 'your-secret-key-change-in-production';
      expect(() => ENV.getJwtSecret()).toThrow();
    } finally {
      process.env.NODE_ENV = origNodeEnv;
      process.env.JWT_SECRET = origSecret;
    }
  });

  it('hashes password reset tokens, never returns them, and enforces single-use', async () => {
    const { user, token: oldJwt } = await seedTestUser({
      email: 'reset@example.com',
      password: 'OldPassword1',
      role: 'patient',
    });

    const forgotRes = await request(app).post('/api/auth/forgot-password').send({
      email: 'reset@example.com',
      role: 'patient',
    });
    expect(forgotRes.status).toBe(200);
    expect(forgotRes.body.resetToken).toBeUndefined();

    // Non-existent user gets identical response
    const missingForgotRes = await request(app).post('/api/auth/forgot-password').send({
      email: 'nobody@example.com',
      role: 'patient',
    });
    expect(missingForgotRes.status).toBe(200);
    expect(missingForgotRes.body.message).toBe(forgotRes.body.message);

    // Replace stored hash with known raw token for deterministic test
    const rawToken = crypto.randomBytes(32).toString('hex');
    const db = getDB();
    const userDoc = await db.collection('users').findOne({ id: user.id });
    expect(userDoc.resetPasswordTokenHash).toBeTruthy();
    expect(userDoc.resetPasswordToken).toBeUndefined();

    await db.collection('users').updateOne(
      { id: user.id },
      {
        $set: {
          resetPasswordTokenHash: hashResetToken(rawToken),
          resetPasswordExpires: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        },
      }
    );

    // First reset succeeds
    const resetRes = await request(app).post('/api/auth/reset-password').send({
      token: rawToken,
      email: 'reset@example.com',
      role: 'patient',
      newPassword: 'NewPassword9',
    });
    expect(resetRes.status).toBe(200);

    // Old JWT is revoked after password reset
    const oldJwtRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${oldJwt}`);
    expect(oldJwtRes.status).toBe(401);

    // Reuse of same reset token fails
    const reuseRes = await request(app).post('/api/auth/reset-password').send({
      token: rawToken,
      email: 'reset@example.com',
      role: 'patient',
      newPassword: 'AnotherPassword9',
    });
    expect(reuseRes.status).toBe(400);
  });

  it('rejects unauthenticated or non-admin calls to admin endpoints and removed auth duplicates', async () => {
    const { token: patientToken } = await seedTestUser({ role: 'patient' });

    const unauthAdmin = await request(app).get('/api/admin/users');
    expect(unauthAdmin.status).toBe(401);

    const patientAdmin = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${patientToken}`);
    expect(patientAdmin.status).toBe(403);

    // Legacy insecure duplicates on /api/auth must not exist
    const legacyPending = await request(app).get('/api/auth/pending-doctors');
    expect(legacyPending.status).toBe(404);

    const legacyApprove = await request(app).post('/api/auth/approve-doctor').send({ doctorId: 'doc_1' });
    expect(legacyApprove.status).toBe(404);
  });
});
