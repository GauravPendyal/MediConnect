import { connectMongoDB } from '../config/mongodb.js';
import { connectRabbitMQ, getChannel, closeRabbitMQ } from '../config/rabbitmq.js';
import {
  sendRoleBasedWelcomeEmail,
  sendRoleBasedLoginEmail,
  sendFirstLoginWelcomeEmail,
  sendEmail,
  ADMIN_EMAIL,
} from '../services/emailService.js';
import { processRabbitMessage } from '../services/workerReliability.js';

export async function startEmailWorker() {
  try {
    await connectMongoDB().catch(() => {});
    const connectionResult = await connectRabbitMQ();
    const channel = getChannel();

    if (!channel) {
      console.warn('⚠️ Email worker could not obtain RabbitMQ channel:', connectionResult.error?.message || 'Unavailable');
      return;
    }

    const userQueue = 'user_notifications';
    await channel.assertQueue(userQueue, { durable: true });
    await channel.assertQueue(`${userQueue}.dlq`, { durable: true });
    await channel.bindQueue(userQueue, 'user_events', 'signup.*');
    await channel.bindQueue(userQueue, 'user_events', 'login.*');

    const adminQueue = 'admin_notifications';
    await channel.assertQueue(adminQueue, { durable: true });
    await channel.assertQueue(`${adminQueue}.dlq`, { durable: true });
    for (const role of ['patient', 'doctor', 'admin']) {
      await channel.bindQueue(adminQueue, 'user_events', `signup.${role}`);
      await channel.bindQueue(adminQueue, 'user_events', `login.${role}`);
    }

    const doctorQueue = 'doctor_notifications';
    await channel.assertQueue(doctorQueue, { durable: true });
    await channel.assertQueue(`${doctorQueue}.dlq`, { durable: true });
    await channel.bindQueue(doctorQueue, 'doctor_events', 'doctor.signup');
    await channel.bindQueue(doctorQueue, 'doctor_events', 'doctor.approved');

    console.log('📧 Email worker started, waiting for messages...');

    channel.consume(userQueue, async (msg) => {
      await processRabbitMessage({
        channel,
        msg,
        queueName: userQueue,
        consumerName: 'email_worker_user',
        maxRetries: 3,
        handler: async (event) => {
          const { type, email, name, role, timestamp, isFirstLogin } = event;
          if (!email) return;

          if (type === 'signup') {
            await sendRoleBasedWelcomeEmail(email, name, role);
          } else if (type === 'login') {
            if (isFirstLogin) {
              await sendFirstLoginWelcomeEmail(email, name, role, timestamp || new Date().toISOString());
            } else {
              await sendRoleBasedLoginEmail(email, name, role, timestamp || new Date().toISOString());
            }
          }
        },
      });
    });

    channel.consume(adminQueue, async (msg) => {
      await processRabbitMessage({
        channel,
        msg,
        queueName: adminQueue,
        consumerName: 'email_worker_admin',
        maxRetries: 3,
        handler: async (event) => {
          const { type, name, email, role, timestamp } = event;
          const subject = `New ${role} ${type === 'signup' ? 'Registration' : 'Login'} - MediConnect`;
          const text = `User ${name || 'N/A'} (${email}) completed ${type} as ${role} at ${new Date(
            timestamp || Date.now()
          ).toISOString()}.`;
          await sendEmail(ADMIN_EMAIL, subject, text);
        },
      });
    });

    channel.consume(doctorQueue, async (msg) => {
      await processRabbitMessage({
        channel,
        msg,
        queueName: doctorQueue,
        consumerName: 'email_worker_doctor',
        maxRetries: 3,
        handler: async (event) => {
          if (event.type === 'doctor.approved' && event.email) {
            await sendEmail(
              event.email,
              'Your MediConnect Doctor Account Has Been Approved',
              `Hi ${event.name || 'Doctor'},\n\nYour doctor account has been approved. You can now log in and access the system.\n\nBest regards,\nMediConnect Team`
            );
          }
        },
      });
    });
  } catch (error) {
    console.error('Email worker error:', error.message);
  }
}

if (process.argv[1] && process.argv[1].endsWith('emailWorker.js')) {
  process.on('SIGTERM', async () => {
    await closeRabbitMQ().catch(() => {});
    process.exit(0);
  });
  startEmailWorker().catch(console.error);
}
