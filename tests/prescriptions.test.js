import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import {
  setupTestDb,
  clearTestCollections,
  teardownTestDb,
  seedTestUser,
  seedTestMedicine,
} from './testHelper.js';
import { app } from '../server/server.js';
import { createPrescription } from '../server/models/prescriptionModel.js';
import { parseStructuredMedicinesFromText } from '../server/services/ocrService.js';
import {
  doesPrescribedMedicineMatch,
  validateImageUpload,
  savePrivatePrescriptionImage,
} from '../server/services/prescriptionService.js';
import { processOcrJob } from '../server/workers/ocrWorker.js';
import { getDB } from '../server/config/mongodb.js';

describe('Prescription Security, OCR Integrity & Upload Hardening', () => {
  beforeAll(async () => {
    await setupTestDb();
  });

  beforeEach(async () => {
    await clearTestCollections();
  });

  afterAll(async () => {
    await teardownTestDb();
  });

  it('blocks checkout when prescription-required medicine has missing, expired, or other-patient prescription', async () => {
    const { user: doc } = await seedTestUser({ role: 'doctor', status: 'active' });
    const { user: patA, token: tokenA } = await seedTestUser({ role: 'patient' });
    const { user: patB } = await seedTestUser({ role: 'patient' });
    const db = getDB();
    const patADoc = await db.collection('patients').findOne({ userId: patA.id });
    const patBDoc = await db.collection('patients').findOne({ userId: patB.id });

    const rxMed = await seedTestMedicine({
      id: 'med_amox_500',
      name: 'Amoxicillin 500mg',
      price: 120,
      stock: 10,
      requiresPrescription: true,
    });

    // 1. Missing prescription -> 403
    const missingRxRes = await request(app)
      .post('/api/orders/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        items: [{ medicineId: rxMed.id, quantity: 1 }],
        shippingAddress: '123 Main Street, Hyderabad - 500001',
        paymentMethod: 'cod',
      });
    expect(missingRxRes.status).toBe(403);
    expect(missingRxRes.body.requiresPrescription).toBe(true);

    // 2. Prescription belonging to patient B -> still 403 for patient A
    await createPrescription({
      doctorId: doc.id,
      patientId: patBDoc.id,
      userId: patB.id,
      medicines: [{ name: 'Amoxicillin 500mg' }],
      status: 'verified',
    });

    const otherPatientRes = await request(app)
      .post('/api/orders/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        items: [{ medicineId: rxMed.id, quantity: 1 }],
        shippingAddress: '123 Main Street, Hyderabad - 500001',
        paymentMethod: 'cod',
      });
    expect(otherPatientRes.status).toBe(403);

    // 3. Expired prescription for patient A -> 403
    await createPrescription({
      doctorId: doc.id,
      patientId: patADoc.id,
      userId: patA.id,
      medicines: [{ name: 'Amoxicillin 500mg' }],
      status: 'verified',
      expiresAt: '2020-01-01T00:00:00.000Z',
    });

    const expiredRes = await request(app)
      .post('/api/orders/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        items: [{ medicineId: rxMed.id, quantity: 1 }],
        shippingAddress: '123 Main Street, Hyderabad - 500001',
        paymentMethod: 'cod',
      });
    expect(expiredRes.status).toBe(403);

    // 4. Valid non-expired verified prescription for patient A -> 201
    await createPrescription({
      doctorId: doc.id,
      patientId: patADoc.id,
      userId: patA.id,
      medicines: [{ name: 'Amoxicillin 500mg' }],
      status: 'verified',
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    });

    const validRes = await request(app)
      .post('/api/orders/checkout')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        items: [{ medicineId: rxMed.id, quantity: 1 }],
        shippingAddress: '123 Main Street, Hyderabad - 500001',
        paymentMethod: 'cod',
      });
    expect(validRes.status).toBe(201);
  });

  it('rejects loose substring medicine matches and wrong strengths', () => {
    expect(doesPrescribedMedicineMatch('cin', 'Azithromycin 500mg')).toBe(false);
    expect(doesPrescribedMedicineMatch('Amoxicillin 250mg', 'Amoxicillin 500mg')).toBe(false);
    expect(doesPrescribedMedicineMatch('Tab. Amoxicillin 500mg', 'Amoxicillin 500mg')).toBe(true);
    expect(doesPrescribedMedicineMatch('Paracetamol 500mg', 'Paracetamol 500mg')).toBe(true);
  });

  it('preserves numeric zeroes, strength, units, frequency, and line structure in OCR parsing', () => {
    const rawOcr = [
      'Dr. Priya Sharma',
      'Date: 12/12/2026',
      '1. Tab. Paracetamol 500mg twice daily 5 days',
      '2. Cap. Amoxicillin 500mg 1-0-1 7 days',
      'Take after food',
    ].join('\n');

    const parsed = parseStructuredMedicinesFromText(rawOcr);
    expect(parsed.length).toBe(2);
    expect(parsed[0].name).toContain('Paracetamol');
    expect(parsed[0].strength).toBe('500mg');
    expect(parsed[0].frequency).toMatch(/twice daily/i);
    expect(parsed[0].duration).toMatch(/5 days/i);

    expect(parsed[1].name).toContain('Amoxicillin');
    expect(parsed[1].strength).toBe('500mg');
    expect(parsed[1].rawLine).toContain('500mg');
    expect(parsed[1].rawLine).toContain('1-0-1');
    expect(parsed[1].rawLine).not.toContain('5oomg');
  });

  it('rejects malicious non-image uploads disguised as JPEG and protects private prescription images', async () => {
    const { user: patA, token: tokenA } = await seedTestUser({ role: 'patient' });
    const { token: tokenB } = await seedTestUser({ role: 'patient' });

    const htmlPayload = Buffer.from('<html><script>alert(1)</script></html>');
    const badMagic = validateImageUpload({ buffer: htmlPayload, declaredMime: 'image/jpeg' });
    expect(badMagic.valid).toBe(false);

    const maliciousDataUri = `data:image/jpeg;base64,${htmlPayload.toString('base64')}`;
    const uploadRes = await request(app)
      .post('/api/search/upload-prescription')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ image: maliciousDataUri });
    expect(uploadRes.status).toBe(400);

    // Valid PNG magic bytes stored privately
    const minimalPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);
    const saved = savePrivatePrescriptionImage(minimalPng, '.png');
    const db = getDB();
    await db.collection('prescriptions').insertOne({
      _id: 'rx_priv_1',
      id: 'rx_priv_1',
      userId: patA.id,
      storagePath: saved.relativePath,
      mimeType: 'image/png',
      status: 'pending_verification',
      createdAt: new Date().toISOString(),
    });

    // Patient B cannot read or download Patient A's prescription image
    const otherImageRes = await request(app)
      .get('/api/search/prescription/rx_priv_1/image')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(otherImageRes.status).toBe(403);

    // Owner can access
    const ownerImageRes = await request(app)
      .get('/api/search/prescription/rx_priv_1/image')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(ownerImageRes.status).toBe(200);
  });

  it('keeps OCR worker retries idempotent and avoids duplicate prescription records', async () => {
    const db = getDB();
    await db.collection('prescriptions').insertOne({
      _id: 'rx_retry_1',
      id: 'rx_retry_1',
      userId: 'user_rx_1',
      status: 'pending_verification',
      rawText: 'Amoxicillin 500mg',
      createdAt: new Date().toISOString(),
    });

    // Re-running OCR job on an already-processed prescription skips safely without duplicating
    await processOcrJob({ prescriptionId: 'rx_retry_1', userId: 'user_rx_1' });
    const count = await db.collection('prescriptions').countDocuments({ id: 'rx_retry_1' });
    expect(count).toBe(1);
  });
});
