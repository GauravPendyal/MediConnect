import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import {
  setupTestDb,
  clearTestCollections,
  teardownTestDb,
  seedTestUser,
  seedTestMedicine,
  signRazorpayTestSignature,
  signWebhookTestSignature,
} from './testHelper.js';
import { app } from '../server/server.js';
import { createPaymentOrder, initiateRefund, processRazorpayWebhook } from '../server/services/paymentService.js';
import { getPaymentById } from '../server/models/paymentModel.js';
import { getDB } from '../server/config/mongodb.js';

describe('Payment Security, HMAC Verification, Webhooks & Refunds', () => {
  beforeAll(async () => {
    await setupTestDb();
  });

  beforeEach(async () => {
    await clearTestCollections();
    process.env.NODE_ENV = 'test';
    process.env.ENABLE_MOCK_PAYMENTS = 'false';
  });

  afterAll(async () => {
    await teardownTestDb();
  });

  it('creates order with authoritative DB amount (ignores client price) and verifies valid HMAC-SHA256 signature', async () => {
    const { user: doc } = await seedTestUser({ role: 'doctor', consultationPrice: 950 });
    const { user: pat, token: patToken } = await seedTestUser({ role: 'patient' });

    const fakeFetch = async () => ({
      ok: true,
      json: async () => ({ id: 'order_rzp_valid_1', amount: 95000, currency: 'INR', status: 'created' }),
    });

    const order = await createPaymentOrder(
      { userId: pat.id, purpose: 'appointment', doctorId: doc.id, paymentMethod: 'razorpay' },
      { fetchImpl: fakeFetch }
    );
    expect(order.amount).toBe(950);
    expect(order.amountInPaise).toBe(95000);
    expect(order.isSimulated).toBe(false);

    const paymentId = 'pay_rzp_valid_1';
    const sig = signRazorpayTestSignature(order.razorpayOrderId, paymentId);

    const verifyRes = await request(app)
      .post('/api/payment/verify')
      .set('Authorization', `Bearer ${patToken}`)
      .send({
        paymentRecordId: order.id,
        razorpay_order_id: order.razorpayOrderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: sig,
      });

    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data.verified).toBe(true);
    expect(verifyRes.body.data.paymentStatus).toBe('paid');
  });

  it('rejects invalid signature and marks payment failed', async () => {
    const { user: doc } = await seedTestUser({ role: 'doctor', consultationPrice: 500 });
    const { user: pat, token: patToken } = await seedTestUser({ role: 'patient' });

    const order = await createPaymentOrder(
      { userId: pat.id, purpose: 'appointment', doctorId: doc.id },
      {
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({ id: 'order_rzp_badsig_1', amount: 50000, currency: 'INR' }),
        }),
      }
    );

    const badVerify = await request(app)
      .post('/api/payment/verify')
      .set('Authorization', `Bearer ${patToken}`)
      .send({
        paymentRecordId: order.id,
        razorpay_order_id: order.razorpayOrderId,
        razorpay_payment_id: 'pay_forged_1',
        razorpay_signature: 'deadbeef'.repeat(8),
      });

    expect(badVerify.status).toBe(400);
    const persisted = await getPaymentById(order.id);
    expect(persisted.paymentStatus).toBe('failed');

    // Cannot verify a failed payment afterward even with valid sig
    const retryValidSig = signRazorpayTestSignature(order.razorpayOrderId, 'pay_forged_1');
    const retryRes = await request(app)
      .post('/api/payment/verify')
      .set('Authorization', `Bearer ${patToken}`)
      .send({
        paymentRecordId: order.id,
        razorpay_order_id: order.razorpayOrderId,
        razorpay_payment_id: 'pay_forged_1',
        razorpay_signature: retryValidSig,
      });
    expect(retryRes.status).toBe(409);
  });

  it('rejects verification by a different user and prevents gateway payment ID replay across orders', async () => {
    const { user: doc } = await seedTestUser({ role: 'doctor', consultationPrice: 700 });
    const { user: patA, token: tokenA } = await seedTestUser({ role: 'patient' });
    const { user: patB, token: tokenB } = await seedTestUser({ role: 'patient' });

    const orderA = await createPaymentOrder(
      { userId: patA.id, purpose: 'appointment', doctorId: doc.id },
      {
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({ id: 'order_rzp_userA', amount: 70000, currency: 'INR' }),
        }),
      }
    );
    const sigA = signRazorpayTestSignature(orderA.razorpayOrderId, 'pay_shared_1');

    // User B cannot verify User A's payment
    const hijackRes = await request(app)
      .post('/api/payment/verify')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        paymentRecordId: orderA.id,
        razorpay_order_id: orderA.razorpayOrderId,
        razorpay_payment_id: 'pay_shared_1',
        razorpay_signature: sigA,
      });
    expect(hijackRes.status).toBe(403);

    // User A verifies legitimately
    const okRes = await request(app)
      .post('/api/payment/verify')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        paymentRecordId: orderA.id,
        razorpay_order_id: orderA.razorpayOrderId,
        razorpay_payment_id: 'pay_shared_1',
        razorpay_signature: sigA,
      });
    expect(okRes.status).toBe(200);

    // Replaying pay_shared_1 on a second order must be rejected
    const orderB = await createPaymentOrder(
      { userId: patB.id, purpose: 'appointment', doctorId: doc.id },
      {
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({ id: 'order_rzp_userB', amount: 70000, currency: 'INR' }),
        }),
      }
    );
    const sigReplay = signRazorpayTestSignature(orderB.razorpayOrderId, 'pay_shared_1');
    const replayRes = await request(app)
      .post('/api/payment/verify')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        paymentRecordId: orderB.id,
        razorpay_order_id: orderB.razorpayOrderId,
        razorpay_payment_id: 'pay_shared_1',
        razorpay_signature: sigReplay,
      });
    expect(replayRes.status).toBe(409);
  });

  it('rejects invalid webhook signatures, rejects amount mismatch, and deduplicates duplicate webhooks', async () => {
    const { user: doc } = await seedTestUser({ role: 'doctor', consultationPrice: 800 });
    const { user: pat } = await seedTestUser({ role: 'patient' });

    const order = await createPaymentOrder(
      { userId: pat.id, purpose: 'appointment', doctorId: doc.id },
      {
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({ id: 'order_wh_1', amount: 80000, currency: 'INR' }),
        }),
      }
    );

    const invalidWebhook = await request(app)
      .post('/api/payment/webhook')
      .set('x-razorpay-signature', 'invalid_sig')
      .send({ event: 'payment.captured' });
    expect(invalidWebhook.status).toBe(401);

    // Amount mismatch webhook
    const mismatchPayload = JSON.stringify({
      id: 'evt_mismatch_1',
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_wh_mismatch',
            order_id: order.razorpayOrderId,
            amount: 100, // Wrong amount!
            currency: 'INR',
            method: 'upi',
          },
        },
      },
    });
    const mismatchSig = signWebhookTestSignature(mismatchPayload);
    const mismatchRes = await processRazorpayWebhook(mismatchPayload, mismatchSig, 'evt_mismatch_1');
    expect(mismatchRes.processed).toBe(false);
    expect((await getPaymentById(order.id)).paymentStatus).toBe('failed');

    // Valid webhook + duplicate delivery test
    const order2 = await createPaymentOrder(
      { userId: pat.id, purpose: 'appointment', doctorId: doc.id },
      {
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({ id: 'order_wh_2', amount: 80000, currency: 'INR' }),
        }),
      }
    );
    const validPayload = JSON.stringify({
      id: 'evt_valid_1',
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_wh_valid_2',
            order_id: order2.razorpayOrderId,
            amount: 80000,
            currency: 'INR',
            method: 'card',
          },
        },
      },
    });
    const validSig = signWebhookTestSignature(validPayload);
    const wh1 = await request(app)
      .post('/api/payment/webhook')
      .set('x-razorpay-signature', validSig)
      .set('x-razorpay-event-id', 'evt_valid_1')
      .set('Content-Type', 'application/json')
      .send(validPayload);
    expect(wh1.status).toBe(200);
    expect((await getPaymentById(order2.id)).paymentStatus).toBe('paid');

    const wh2 = await request(app)
      .post('/api/payment/webhook')
      .set('x-razorpay-signature', validSig)
      .set('x-razorpay-event-id', 'evt_valid_1')
      .set('Content-Type', 'application/json')
      .send(validPayload);
    expect(wh2.status).toBe(200);
    expect(wh2.body.data.duplicate).toBe(true);
  });

  it('processes refunds for paid transactions and prohibits mock payments in production', async () => {
    const { user: doc } = await seedTestUser({ role: 'doctor', consultationPrice: 500 });
    const { user: pat, token: patToken } = await seedTestUser({ role: 'patient' });

    const order = await createPaymentOrder(
      { userId: pat.id, purpose: 'appointment', doctorId: doc.id },
      {
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({ id: 'order_rfnd_1', amount: 50000, currency: 'INR' }),
        }),
      }
    );

    const db = getDB();
    await db.collection('payments').updateOne(
      { id: order.id },
      { $set: { paymentStatus: 'paid', razorpayPaymentId: 'pay_rfnd_1' } }
    );

    const refunded = await initiateRefund(
      { paymentId: order.id, requestedBy: pat.id, reason: 'Patient cancelled' },
      {
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({ id: 'rfnd_gateway_1', status: 'processed', amount: 50000 }),
        }),
      }
    );
    expect(refunded.paymentStatus).toBe('refunded');
    expect(refunded.refundId).toBe('rfnd_gateway_1');

    // Mock payment prohibited in production even if ENABLE_MOCK_PAYMENTS=true
    const origEnv = process.env.NODE_ENV;
    const origMock = process.env.ENABLE_MOCK_PAYMENTS;
    try {
      process.env.NODE_ENV = 'production';
      process.env.ENABLE_MOCK_PAYMENTS = 'true';

      const mockOrderRes = await request(app)
        .post('/api/payment/create-order')
        .set('Authorization', `Bearer ${patToken}`)
        .send({ purpose: 'appointment', doctorId: doc.id, paymentMethod: 'mock' });
      expect(mockOrderRes.status).toBe(403);

      const simCompleteRes = await request(app)
        .post('/api/payment/simulate-complete')
        .set('Authorization', `Bearer ${patToken}`)
        .send({ paymentRecordId: order.id });
      expect(simCompleteRes.status).toBe(403);
    } finally {
      process.env.NODE_ENV = origEnv;
      process.env.ENABLE_MOCK_PAYMENTS = origMock;
    }
  });
});
