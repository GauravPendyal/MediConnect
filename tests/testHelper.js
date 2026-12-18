import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';

process.env.NODE_ENV = 'test';
process.env.MONGODB_DB_NAME = 'mediconnect_test_audit';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-at-least-32-chars-long-012345';
process.env.RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || 'rzp_test_key_123';
process.env.RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || 'rzp_test_secret_1234567890abcdef';
process.env.RAZORPAY_WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET || 'rzp_webhook_secret_1234567890';
process.env.UPLOADS_DIR = 'storage/test_uploads';
process.env.ENABLE_MOCK_PAYMENTS = 'false';

import { connectMongoDB, closeMongoDB, getDB } from '../server/config/mongodb.js';
import { generateToken } from '../server/services/authService.js';

export async function setupTestDb() {
  const res = await connectMongoDB();
  if (!res.success) {
    throw res.error || new Error('Failed to connect to MongoDB for tests');
  }
  return getDB();
}

export async function clearTestCollections() {
  const db = getDB();
  const collections = await db.listCollections().toArray();
  for (const col of collections) {
    await db.collection(col.name).deleteMany({});
  }
}

export async function teardownTestDb() {
  const uploadsPath = path.resolve(process.cwd(), process.env.UPLOADS_DIR || 'storage/test_uploads');
  if (fs.existsSync(uploadsPath)) {
    fs.rmSync(uploadsPath, { recursive: true, force: true });
  }
  await closeMongoDB();
}

export async function seedTestUser({
  id = `user_${crypto.randomUUID()}`,
  name = 'Test User',
  email = `user_${crypto.randomUUID().slice(0, 8)}@example.com`,
  password = 'Password123',
  role = 'patient',
  status = 'active',
  consultationPrice = 600,
  specialization = 'Cardiology',
  tokenVersion = 0,
} = {}) {
  const db = getDB();
  const hashedPassword = await bcrypt.hash(password, 10);
  const now = new Date().toISOString();

  const user = {
    id,
    name,
    email: email.toLowerCase(),
    password: hashedPassword,
    role,
    status,
    tokenVersion,
    ...(role === 'doctor' ? { consultationPrice, specialization } : {}),
    createdAt: now,
    updatedAt: now,
  };

  await db.collection('users').insertOne(user);

  if (role === 'patient') {
    await db.collection('patients').insertOne({
      id: `patient_${crypto.randomUUID()}`,
      userId: id,
      name,
      email: email.toLowerCase(),
      medicalHistory: [],
      allergies: [],
      createdAt: now,
      updatedAt: now,
    });
  }

  const token = generateToken(id, email, role, tokenVersion);
  return { user, token };
}

export async function seedTestMedicine({
  id = `med_${crypto.randomUUID().slice(0, 8)}`,
  name = 'Paracetamol 500mg',
  category = 'Tablet',
  price = 50,
  stock = 20,
  requiresPrescription = false,
} = {}) {
  const db = getDB();
  const now = new Date().toISOString();
  const doc = {
    id,
    name,
    category,
    price,
    stock,
    requiresPrescription,
    createdAt: now,
    updatedAt: now,
  };
  await db.collection('medicines').insertOne(doc);
  return doc;
}

export function signRazorpayTestSignature(orderId, paymentId, secret = process.env.RAZORPAY_KEY_SECRET) {
  return crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
}

export function signWebhookTestSignature(rawBody, secret = process.env.RAZORPAY_WEBHOOK_SECRET) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

export function getFutureDate(daysAhead = 3) {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  return d.toISOString().split('T')[0];
}
