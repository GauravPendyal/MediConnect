/**
 * Worker Reliability Utilities
 * Provides idempotent event deduplication, bounded retries, and Dead-Letter Queue (DLQ) routing.
 */

import crypto from 'crypto';
import { getDB, isMongoConnected } from '../config/mongodb.js';

/**
 * Claim an event ID for idempotent processing. Returns true if newly claimed, false if already processed.
 */
export async function claimEventProcessing(eventKey, consumerName) {
  if (!eventKey || !isMongoConnected()) {
    return true;
  }
  try {
    const db = getDB();
    await db.collection('processedEvents').insertOne({
      eventId: `${consumerName}:${eventKey}`,
      consumerName,
      processedAt: new Date().toISOString(),
    });
    return true;
  } catch (err) {
    if (err?.code === 11000) {
      return false;
    }
    throw err;
  }
}

export function deriveEventId(msg, payload, fallbackPrefix = 'evt') {
  if (payload?.eventId) return String(payload.eventId);
  if (msg?.properties?.messageId) return String(msg.properties.messageId);
  const hash = crypto
    .createHash('sha256')
    .update(msg?.content || JSON.stringify(payload || {}))
    .digest('hex')
    .slice(0, 24);
  return `${fallbackPrefix}_${hash}`;
}

/**
 * Process a RabbitMQ message with idempotency, bounded retries, and DLQ routing.
 */
export async function processRabbitMessage({
  channel,
  msg,
  queueName,
  consumerName,
  maxRetries = 3,
  handler,
}) {
  if (!msg) return;

  const dlqName = `${queueName}.dlq`;
  const headers = msg.properties?.headers || {};
  const retryCount = Number(headers['x-retry-count'] || 0);

  let payload;
  try {
    payload = JSON.parse(msg.content.toString('utf8'));
  } catch (parseErr) {
    console.error(`❌ Invalid JSON in ${queueName}, routing to DLQ:`, parseErr.message);
    await channel.assertQueue(dlqName, { durable: true });
    channel.sendToQueue(dlqName, msg.content, {
      persistent: true,
      headers: { ...headers, 'x-dlq-reason': 'invalid_json', 'x-failed-at': new Date().toISOString() },
    });
    channel.ack(msg);
    return;
  }

  const eventKey = deriveEventId(msg, payload, queueName);

  try {
    const claimed = await claimEventProcessing(eventKey, consumerName);
    if (!claimed) {
      // Already processed — idempotent ack
      channel.ack(msg);
      return;
    }

    await handler(payload, msg);
    channel.ack(msg);
  } catch (err) {
    console.error(`❌ Worker error in ${consumerName} (attempt ${retryCount + 1}/${maxRetries}):`, err.message);

    // Release idempotency claim so retry can re-attempt
    if (isMongoConnected()) {
      await getDB()
        .collection('processedEvents')
        .deleteOne({ eventId: `${consumerName}:${eventKey}` })
        .catch(() => {});
    }

    if (retryCount < maxRetries) {
      channel.sendToQueue(queueName, msg.content, {
        persistent: true,
        headers: {
          ...headers,
          'x-retry-count': retryCount + 1,
          'x-last-error': String(err.message).slice(0, 200),
        },
      });
      channel.ack(msg);
    } else {
      await channel.assertQueue(dlqName, { durable: true });
      channel.sendToQueue(dlqName, msg.content, {
        persistent: true,
        headers: {
          ...headers,
          'x-retry-count': retryCount,
          'x-dlq-reason': String(err.message).slice(0, 200),
          'x-failed-at': new Date().toISOString(),
        },
      });
      channel.ack(msg);
    }
  }
}
