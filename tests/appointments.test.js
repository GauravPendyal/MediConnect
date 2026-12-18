import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import {
  setupTestDb,
  clearTestCollections,
  teardownTestDb,
  seedTestUser,
  signRazorpayTestSignature,
  getFutureDate,
} from './testHelper.js';
import { app } from '../server/server.js';
import { createPaymentOrder, verifyPaymentTransaction } from '../server/services/paymentService.js';
import { getDB } from '../server/config/mongodb.js';

async function createPaidAppointmentPayment(patientUserId, doctorId, suffix) {
  const order = await createPaymentOrder(
    { userId: patientUserId, purpose: 'appointment', doctorId },
    {
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ id: `order_apt_${suffix}`, amount: 60000, currency: 'INR' }),
      }),
    }
  );
  const payId = `pay_apt_${suffix}`;
  const sig = signRazorpayTestSignature(order.razorpayOrderId, payId);
  const verified = await verifyPaymentTransaction({
    userId: patientUserId,
    paymentRecordId: order.id,
    razorpay_order_id: order.razorpayOrderId,
    razorpay_payment_id: payId,
    razorpay_signature: sig,
  });
  return verified;
}

describe('Appointment Booking, Concurrency, Rescheduling & Status Transitions', () => {
  beforeAll(async () => {
    await setupTestDb();
  });

  beforeEach(async () => {
    await clearTestCollections();
  });

  afterAll(async () => {
    await teardownTestDb();
  });

  it('books an appointment successfully with verified payment and blocks missing/fake payment', async () => {
    const { user: doc } = await seedTestUser({ role: 'doctor', consultationPrice: 600 });
    const { user: pat, token: patToken } = await seedTestUser({ role: 'patient' });
    const futureDate = getFutureDate(3);

    // Missing payment rejected
    const missingPay = await request(app)
      .post('/api/patient/appointments')
      .set('Authorization', `Bearer ${patToken}`)
      .send({ doctorId: doc.id, date: futureDate, time: '10:00' });
    expect(missingPay.status).toBe(402);

    // Fake payment rejected even if client tries to pass paymentStatus: 'paid'
    const fakePay = await request(app)
      .post('/api/patient/appointments')
      .set('Authorization', `Bearer ${patToken}`)
      .send({
        doctorId: doc.id,
        date: futureDate,
        time: '10:00',
        paymentStatus: 'paid',
        paymentId: 'fake_pay_123',
        paymentRecordId: 'pay_nonexistent',
      });
    expect(fakePay.status).toBe(402);

    // Past date rejected
    const paid = await createPaidAppointmentPayment(pat.id, doc.id, 'ok1');
    const pastBook = await request(app)
      .post('/api/patient/appointments')
      .set('Authorization', `Bearer ${patToken}`)
      .send({
        doctorId: doc.id,
        date: '2020-01-01',
        time: '10:00',
        paymentRecordId: paid.id,
      });
    expect(pastBook.status).toBe(400);

    // Valid booking succeeds
    const validBook = await request(app)
      .post('/api/patient/appointments')
      .set('Authorization', `Bearer ${patToken}`)
      .send({
        doctorId: doc.id,
        date: futureDate,
        time: '10:00 AM',
        paymentRecordId: paid.id,
      });
    expect(validBook.status).toBe(201);
    expect(validBook.body.data.time).toBe('10:00');
    expect(validBook.body.data.status).toBe('confirmed');
  });

  it('prevents double booking and concurrent slot race conditions', async () => {
    const { user: doc } = await seedTestUser({ role: 'doctor', consultationPrice: 600 });
    const { user: pat1, token: token1 } = await seedTestUser({ role: 'patient' });
    const { user: pat2, token: token2 } = await seedTestUser({ role: 'patient' });
    const futureDate = getFutureDate(4);

    const paid1 = await createPaidAppointmentPayment(pat1.id, doc.id, 'race1');
    const paid2 = await createPaidAppointmentPayment(pat2.id, doc.id, 'race2');

    // Concurrent booking of the exact same doctor slot
    const [res1, res2] = await Promise.all([
      request(app)
        .post('/api/patient/appointments')
        .set('Authorization', `Bearer ${token1}`)
        .send({ doctorId: doc.id, date: futureDate, time: '11:00', paymentRecordId: paid1.id }),
      request(app)
        .post('/api/patient/appointments')
        .set('Authorization', `Bearer ${token2}`)
        .send({ doctorId: doc.id, date: futureDate, time: '11:00', paymentRecordId: paid2.id }),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([201, 409]);

    // The losing patient's payment must be released so they can book another slot
    const winnerToken = res1.status === 201 ? token2 : token1;
    const loserPayment = res1.status === 201 ? paid2 : paid1;
    const retryOtherSlot = await request(app)
      .post('/api/patient/appointments')
      .set('Authorization', `Bearer ${winnerToken}`)
      .send({ doctorId: doc.id, date: futureDate, time: '11:30', paymentRecordId: loserPayment.id });
    expect(retryOtherSlot.status).toBe(201);
  });

  it('rejects rescheduling conflicts, unauthorized cancellations, and invalid status transitions', async () => {
    const { user: doc, token: docToken } = await seedTestUser({ role: 'doctor', consultationPrice: 600 });
    const { user: pat1, token: token1 } = await seedTestUser({ role: 'patient' });
    const { user: pat2, token: token2 } = await seedTestUser({ role: 'patient' });
    const futureDate = getFutureDate(5);

    const paid1 = await createPaidAppointmentPayment(pat1.id, doc.id, 'res1');
    const paid2 = await createPaidAppointmentPayment(pat2.id, doc.id, 'res2');

    const book1 = await request(app)
      .post('/api/patient/appointments')
      .set('Authorization', `Bearer ${token1}`)
      .send({ doctorId: doc.id, date: futureDate, time: '09:30', paymentRecordId: paid1.id });
    const book2 = await request(app)
      .post('/api/patient/appointments')
      .set('Authorization', `Bearer ${token2}`)
      .send({ doctorId: doc.id, date: futureDate, time: '10:30', paymentRecordId: paid2.id });

    const apt1Id = book1.body.data.id;
    const apt2Id = book2.body.data.id;

    // Reschedule apt1 into occupied slot 10:30 -> 409 conflict
    const reschedConflict = await request(app)
      .put(`/api/patient/appointments/${apt1Id}/reschedule`)
      .set('Authorization', `Bearer ${token1}`)
      .send({ newDate: futureDate, newTime: '10:30' });
    expect(reschedConflict.status).toBe(409);

    // Unauthorized cancellation by pat2 -> 403
    const unauthCancel = await request(app)
      .put(`/api/patient/appointments/${apt1Id}/cancel`)
      .set('Authorization', `Bearer ${token2}`)
      .send({ reason: 'Not mine' });
    expect(unauthCancel.status).toBe(403);

    // Authorized cancellation by pat1 succeeds
    const authCancel = await request(app)
      .put(`/api/patient/appointments/${apt1Id}/cancel`)
      .set('Authorization', `Bearer ${token1}`)
      .send({ reason: 'Schedule conflict' });
    expect(authCancel.status).toBe(200);
    expect(authCancel.body.data.status).toBe('cancelled');

    // Invalid transition: doctor trying to mark cancelled appointment as completed -> 400
    const invalidTransition = await request(app)
      .put(`/api/doctor/appointments/${apt1Id}/status`)
      .set('Authorization', `Bearer ${docToken}`)
      .send({ status: 'completed' });
    expect(invalidTransition.status).toBe(400);

    // Valid transition on apt2: confirmed -> completed
    const validTransition = await request(app)
      .put(`/api/doctor/appointments/${apt2Id}/status`)
      .set('Authorization', `Bearer ${docToken}`)
      .send({ status: 'completed' });
    expect(validTransition.status).toBe(200);
    expect(validTransition.body.data.status).toBe('completed');
  });
});
