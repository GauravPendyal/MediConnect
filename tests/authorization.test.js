import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import {
  setupTestDb,
  clearTestCollections,
  teardownTestDb,
  seedTestUser,
  getFutureDate,
} from './testHelper.js';
import { app } from '../server/server.js';
import { createAppointment } from '../server/models/appointmentModel.js';
import { createPrescription } from '../server/models/prescriptionModel.js';
import { createNotification } from '../server/models/notificationModel.js';
import { getDB } from '../server/config/mongodb.js';

describe('Role-Based Access Control & Ownership Enforcement', () => {
  beforeAll(async () => {
    await setupTestDb();
  });

  beforeEach(async () => {
    await clearTestCollections();
  });

  afterAll(async () => {
    await teardownTestDb();
  });

  it('prevents a patient from cancelling or tracking another patient’s appointment or order', async () => {
    const { user: doc } = await seedTestUser({ role: 'doctor', status: 'active' });
    const { user: patA, token: tokenA } = await seedTestUser({ role: 'patient' });
    const { token: tokenB } = await seedTestUser({ role: 'patient' });

    const db = getDB();
    const patientADoc = await db.collection('patients').findOne({ userId: patA.id });

    const apt = await createAppointment({
      doctorId: doc.id,
      doctorName: doc.name,
      patientId: patientADoc.id,
      patientUserId: patA.id,
      patientName: patA.name,
      patientEmail: patA.email,
      date: getFutureDate(4),
      time: '10:00',
      status: 'confirmed',
    });

    const cancelByB = await request(app)
      .put(`/api/patient/appointments/${apt.id}/cancel`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ reason: 'Malicious cancel' });
    expect(cancelByB.status).toBe(403);

    await db.collection('orders').insertOne({
      id: 'ord_owner_test_1',
      userId: patA.id,
      items: [],
      totalAmount: 100,
      status: 'processing',
      createdAt: new Date().toISOString(),
    });

    const trackByB = await request(app)
      .get('/api/orders/ord_owner_test_1/track')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(trackByB.status).toBe(404);

    const trackByA = await request(app)
      .get('/api/orders/ord_owner_test_1/track')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(trackByA.status).toBe(200);
  });

  it('prevents a doctor from modifying another doctor’s appointment or prescription', async () => {
    const { user: docA } = await seedTestUser({ role: 'doctor', status: 'active' });
    const { token: tokenDocB } = await seedTestUser({ role: 'doctor', status: 'active' });
    const { user: patA } = await seedTestUser({ role: 'patient' });
    const db = getDB();
    const patientADoc = await db.collection('patients').findOne({ userId: patA.id });

    const apt = await createAppointment({
      doctorId: docA.id,
      doctorName: docA.name,
      patientId: patientADoc.id,
      patientUserId: patA.id,
      patientName: patA.name,
      patientEmail: patA.email,
      date: getFutureDate(5),
      time: '11:00',
      status: 'confirmed',
    });

    const rx = await createPrescription({
      doctorId: docA.id,
      patientId: patientADoc.id,
      medicines: [{ name: 'Paracetamol 500mg' }],
    });

    const statusUpdateByDocB = await request(app)
      .put(`/api/doctor/appointments/${apt.id}/status`)
      .set('Authorization', `Bearer ${tokenDocB}`)
      .send({ status: 'completed' });
    expect(statusUpdateByDocB.status).toBe(403);

    const rxUpdateByDocB = await request(app)
      .put(`/api/doctor/prescriptions/${rx.id}`)
      .set('Authorization', `Bearer ${tokenDocB}`)
      .send({ diagnosis: 'Tampered' });
    expect(rxUpdateByDocB.status).toBe(404);

    const rxDeleteByDocB = await request(app)
      .delete(`/api/doctor/prescriptions/${rx.id}`)
      .set('Authorization', `Bearer ${tokenDocB}`);
    expect(rxDeleteByDocB.status).toBe(404);
  });

  it('prevents a user from marking another user’s notification as read', async () => {
    const { user: patA } = await seedTestUser({ role: 'patient' });
    const { token: tokenB } = await seedTestUser({ role: 'patient' });

    const notif = await createNotification({
      userId: patA.id,
      userRole: 'patient',
      type: 'info',
      title: 'Private Alert',
      message: 'Private medical notification',
    });

    const res = await request(app)
      .put(`/api/patient/notifications/${notif.id}/read`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(res.status).toBe(404);

    const db = getDB();
    const stillUnread = await db.collection('notifications').findOne({ id: notif.id });
    expect(stillUnread.isRead).toBe(false);
  });

  it('prevents non-admin / non-delivery users from marking orders delivered', async () => {
    const { user: patA, token: tokenPat } = await seedTestUser({ role: 'patient' });
    const { token: tokenAdmin } = await seedTestUser({ role: 'admin' });
    const db = getDB();

    await db.collection('orders').insertOne({
      id: 'ord_delivery_auth_1',
      userId: patA.id,
      items: [],
      totalAmount: 100,
      status: 'processing',
      createdAt: new Date().toISOString(),
    });

    const patAttempt = await request(app)
      .put('/api/orders/ord_delivery_auth_1/delivered')
      .set('Authorization', `Bearer ${tokenPat}`);
    expect(patAttempt.status).toBe(403);

    const adminAttempt = await request(app)
      .put('/api/orders/ord_delivery_auth_1/delivered')
      .set('Authorization', `Bearer ${tokenAdmin}`);
    expect(adminAttempt.status).toBe(200);
  });

  it('blocks unapproved pending_approval doctors from accessing protected doctor routes', async () => {
    const { token: pendingDocToken } = await seedTestUser({
      role: 'doctor',
      status: 'pending_approval',
    });

    const res = await request(app)
      .get('/api/doctor/today-appointments')
      .set('Authorization', `Bearer ${pendingDocToken}`);
    expect(res.status).toBe(403);
  });
});
