/**
 * OCR Worker
 * Processes failed/queued prescription OCR jobs idempotently without creating duplicate records.
 */

import fs from 'fs';
import { connectRabbitMQ, getChannel, closeRabbitMQ } from '../config/rabbitmq.js';
import { connectMongoDB, getDB } from '../config/mongodb.js';
import { createNotification } from '../models/notificationModel.js';
import { extractTextFromImage, parseStructuredMedicinesFromText } from '../services/ocrService.js';
import { resolveSafePrivateUpload } from '../services/prescriptionService.js';
import { matchExtractedMedicinesToCatalog } from '../controllers/searchController.js';
import { processRabbitMessage } from '../services/workerReliability.js';

const QUEUE_NAME = 'ocr_queue';

export async function processOcrJob(data) {
  const { prescriptionId, userId, storagePath } = data;
  if (!prescriptionId) return;

  const db = getDB();
  const rx = await db.collection('prescriptions').findOne({ id: prescriptionId });
  if (!rx) return;

  // Idempotency guard: skip if already processed or verified
  if (['pending_verification', 'verified', 'rejected'].includes(rx.status)) {
    return;
  }

  let sourceBuffer = null;
  if (storagePath || rx.storagePath) {
    const resolved = resolveSafePrivateUpload(storagePath || rx.storagePath);
    if (resolved) {
      sourceBuffer = fs.readFileSync(resolved);
    }
  }

  if (!sourceBuffer) {
    throw new Error('Prescription image not available on disk for OCR retry');
  }

  const { rawText, confidence } = await extractTextFromImage(sourceBuffer);
  const structuredMedicines = parseStructuredMedicinesFromText(rawText);
  const extractedMedicines = structuredMedicines.map((m) => m.name);
  const matches = await matchExtractedMedicinesToCatalog(structuredMedicines);
  const now = new Date().toISOString();

  // Always update existing prescription record in place (never insert duplicates)
  await db.collection('prescriptions').updateOne(
    { id: prescriptionId },
    {
      $set: {
        status: 'pending_verification',
        requiresHumanVerification: true,
        ocrConfidence: confidence,
        rawText,
        extractedText: rawText,
        extractedMedicines,
        structuredMedicines,
        suggestions: matches,
        processedAt: now,
        updatedAt: now,
      },
      $inc: { ocrAttemptCount: 1 },
    }
  );

  await createNotification({
    userId,
    userRole: 'patient',
    type: 'prescription',
    title: 'Prescription Scanned — Pending Verification',
    message: `OCR completed (${structuredMedicines.length} item(s) detected). Review required before purchasing prescription medicines.`,
    relatedId: prescriptionId,
  }).catch(() => {});
}

export async function startOCRWorker() {
  try {
    const mongo = await connectMongoDB();
    if (!mongo.success) return;

    const rabbit = await connectRabbitMQ();
    const channel = getChannel();
    if (!rabbit.success || !channel) {
      console.warn('⚠️ OCR Worker skipped: RabbitMQ unavailable');
      return;
    }

    await channel.assertQueue(QUEUE_NAME, { durable: true });
    await channel.assertQueue(`${QUEUE_NAME}.dlq`, { durable: true });
    console.log(`👁️ OCR Worker listening on ${QUEUE_NAME}...`);

    channel.consume(QUEUE_NAME, async (msg) => {
      await processRabbitMessage({
        channel,
        msg,
        queueName: QUEUE_NAME,
        consumerName: 'ocr_worker',
        maxRetries: 2,
        handler: processOcrJob,
      });
    });
  } catch (error) {
    console.error('OCR Worker startup failed:', error.message);
  }
}

if (process.argv[1] && process.argv[1].endsWith('ocrWorker.js')) {
  process.on('SIGTERM', async () => {
    await closeRabbitMQ().catch(() => {});
    process.exit(0);
  });
  startOCRWorker();
}
