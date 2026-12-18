/**
 * Notification Worker
 * Listens to RabbitMQ events idempotently with bounded retries and DLQ support.
 */

import { connectMongoDB, getDB } from '../config/mongodb.js';
import { connectRabbitMQ, getChannel, closeRabbitMQ } from '../config/rabbitmq.js';
import { createNotification } from '../models/notificationModel.js';
import { processRabbitMessage } from '../services/workerReliability.js';

let workerStarted = false;

export async function handleNotificationEvent(key, data) {
  const db = getDB();

  if (key === 'appointment.booked') {
    await createNotification({
      userId: data.patientUserId || data.patientId,
      userRole: 'patient',
      type: 'appointment',
      title: 'Appointment Confirmed',
      message: `Your appointment has been confirmed for ${data.date} at ${data.time}.`,
      relatedId: data.appointmentId,
    });
    return;
  }

  if (key === 'appointment.reminder') {
    await createNotification({
      userId: data.patientUserId || data.patientId,
      userRole: 'patient',
      type: 'reminder',
      title: 'Upcoming Appointment',
      message: 'Your appointment is coming up soon.',
      relatedId: data.appointmentId,
    });
    return;
  }

  if (key === 'order.created') {
    await createNotification({
      userId: data.userId,
      userRole: 'patient',
      type: 'order',
      title: 'Order Placed Successfully',
      message: `Your order #${data.orderId} has been received.`,
      relatedId: data.orderId,
    });
    return;
  }

  if (key === 'payment.success') {
    await createNotification({
      userId: data.userId,
      userRole: 'patient',
      type: 'payment',
      title: 'Payment Successful',
      message: `Your payment of ₹${data.amount} has been processed successfully.`,
      relatedId: data.orderId || data.transactionId,
    });
    return;
  }

  if (key === 'prescription.created') {
    const prescription = await db.collection('prescriptions').findOne({ id: data.prescriptionId });
    if (prescription) {
      const patient = await db.collection('patients').findOne({ id: prescription.patientId });
      if (patient?.userId) {
        await createNotification({
          userId: patient.userId,
          userRole: 'patient',
          type: 'prescription',
          title: 'New Prescription',
          message: `${prescription.doctorName || 'Your doctor'} has created a prescription for you.`,
          relatedId: prescription.id,
        });
      }
    }
  }
}

export async function startNotificationWorker() {
  if (workerStarted) return;

  const mongoResult = await connectMongoDB();
  if (!mongoResult.success) {
    console.warn('⚠️ Notification Worker skipped: MongoDB unavailable');
    return;
  }

  let channel = getChannel();
  if (!channel) {
    const rabbitResult = await connectRabbitMQ();
    if (!rabbitResult.success) {
      console.warn('⚠️ Notification Worker skipped: RabbitMQ unavailable');
      return;
    }
    channel = rabbitResult.channel;
  }

  try {
    const exchanges = ['user_events', 'doctor_events', 'appointment_events'];
    const queueName = 'notifications_queue';
    await channel.assertQueue(queueName, { durable: true });
    await channel.assertQueue(`${queueName}.dlq`, { durable: true });

    for (const ex of exchanges) {
      await channel.assertExchange(ex, 'topic', { durable: true });
      await channel.bindQueue(queueName, ex, '#');
    }

    workerStarted = true;
    console.log('✅ Notification Worker listening for events...');

    channel.consume(queueName, async (msg) => {
      await processRabbitMessage({
        channel,
        msg,
        queueName,
        consumerName: 'notification_worker',
        maxRetries: 3,
        handler: async (payload, rawMsg) => {
          await handleNotificationEvent(rawMsg.fields.routingKey, payload);
        },
      });
    });
  } catch (error) {
    workerStarted = false;
    console.error('❌ Notification Worker failed to start:', error.message);
  }
}

export async function stopNotificationWorker() {
  workerStarted = false;
  await closeRabbitMQ().catch(() => {});
}

if (process.argv[1] && process.argv[1].endsWith('notificationWorker.js')) {
  startNotificationWorker();
}
