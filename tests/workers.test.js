import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { setupTestDb, clearTestCollections, teardownTestDb } from './testHelper.js';
import { claimEventProcessing, processRabbitMessage } from '../server/services/workerReliability.js';
import { startReminderScheduler, stopReminderScheduler } from '../server/services/appointmentReminderService.js';

describe('Workers, Idempotency, Dead-Letter Routing & Reminder Scheduler', () => {
  beforeAll(async () => {
    await setupTestDb();
  });

  beforeEach(async () => {
    await clearTestCollections();
  });

  afterAll(async () => {
    stopReminderScheduler();
    await teardownTestDb();
  });

  it('deduplicates duplicate event delivery via claimEventProcessing', async () => {
    const first = await claimEventProcessing('evt_dup_1', 'notification_worker');
    const second = await claimEventProcessing('evt_dup_1', 'notification_worker');
    expect(first).toBe(true);
    expect(second).toBe(false);
  });

  it('retries failed worker messages up to maxRetries then sends poison messages to DLQ', async () => {
    const sent = [];
    const acked = [];
    const assertedQueues = [];

    const fakeChannel = {
      assertQueue: async (q) => {
        assertedQueues.push(q);
      },
      sendToQueue: (q, content, opts) => {
        sent.push({ q, content, opts });
      },
      ack: (m) => {
        acked.push(m);
      },
    };

    const failingHandler = async () => {
      throw new Error('Simulated transient failure');
    };

    // Attempt 0 -> requeued to main queue with x-retry-count = 1
    const msg0 = {
      content: Buffer.from(JSON.stringify({ eventId: 'evt_fail_1' })),
      properties: { headers: {} },
    };
    await processRabbitMessage({
      channel: fakeChannel,
      msg: msg0,
      queueName: 'notifications_queue',
      consumerName: 'notification_worker',
      maxRetries: 2,
      handler: failingHandler,
    });
    expect(sent[0].q).toBe('notifications_queue');
    expect(sent[0].opts.headers['x-retry-count']).toBe(1);
    expect(acked).toHaveLength(1);

    // Attempt 2 (already at maxRetries) -> routed to DLQ
    const msgMax = {
      content: Buffer.from(JSON.stringify({ eventId: 'evt_fail_1' })),
      properties: { headers: { 'x-retry-count': 2 } },
    };
    await processRabbitMessage({
      channel: fakeChannel,
      msg: msgMax,
      queueName: 'notifications_queue',
      consumerName: 'notification_worker',
      maxRetries: 2,
      handler: failingHandler,
    });
    expect(assertedQueues).toContain('notifications_queue.dlq');
    expect(sent[1].q).toBe('notifications_queue.dlq');
    expect(acked).toHaveLength(2);
  });

  it('avoids creating duplicate reminder scheduler intervals', () => {
    const h1 = startReminderScheduler(600000);
    const h2 = startReminderScheduler(600000);
    expect(h1).toBe(h2);
    stopReminderScheduler();
  });
});
