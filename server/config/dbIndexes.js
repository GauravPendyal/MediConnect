import { getDB } from './mongodb.js';

/**
 * Create and verify all critical MongoDB indexes across collections.
 */
export async function ensureDatabaseIndexes() {
  const db = getDB();

  const safeCreateIndex = async (collectionName, keySpec, options = {}) => {
    const col = db.collection(collectionName);
    try {
      await col.createIndex(keySpec, options);
    } catch (err) {
      if (
        err.codeName === 'IndexKeySpecsConflict' ||
        err.codeName === 'IndexOptionsConflict' ||
        err.code === 85 ||
        err.code === 86
      ) {
        if (options.name) {
          try {
            await col.dropIndex(options.name);
            await col.createIndex(keySpec, options);
            return;
          } catch (retryErr) {
            console.warn(`⚠️ Index recreate skipped on ${collectionName}.${options.name}: ${retryErr.message}`);
            return;
          }
        }
        console.warn(`⚠️ Index conflict on ${collectionName}: ${err.message}`);
      } else {
        throw err;
      }
    }
  };

  // Users
  await safeCreateIndex('users', { email: 1 }, { unique: true, name: 'users_email_unique' });
  await safeCreateIndex('users', { id: 1 }, { unique: true, sparse: true, name: 'users_id_unique' });
  await safeCreateIndex('users', { role: 1, status: 1 }, { name: 'users_role_status' });

  // Patients
  await safeCreateIndex('patients', { id: 1 }, { unique: true, sparse: true, name: 'patients_id_unique' });
  await safeCreateIndex('patients', { userId: 1 }, { unique: true, sparse: true, name: 'patients_userId_unique' });
  await safeCreateIndex('patients', { doctorId: 1 }, { name: 'patients_doctorId' });

  // Appointments — unique partial index prevents double-booking concurrently
  await safeCreateIndex(
    'appointments',
    { doctorId: 1, date: 1, time: 1 },
    {
      unique: true,
      name: 'doctor_appointment_slot_unique',
      partialFilterExpression: {
        status: { $in: ['scheduled', 'confirmed', 'rescheduled', 'pending'] },
      },
    }
  );
  await safeCreateIndex('appointments', { id: 1 }, { unique: true, sparse: true, name: 'appointments_id_unique' });
  await safeCreateIndex('appointments', { patientId: 1, date: 1 }, { name: 'appointments_patient_date' });
  await safeCreateIndex('appointments', { doctorId: 1, date: 1 }, { name: 'appointments_doctor_date' });

  // Payments
  await safeCreateIndex('payments', { id: 1 }, { unique: true, name: 'payments_id_unique' });
  await safeCreateIndex(
    'payments',
    { razorpayOrderId: 1 },
    {
      unique: true,
      name: 'payments_rzp_order_unique',
      partialFilterExpression: { razorpayOrderId: { $type: 'string' } },
    }
  );
  await safeCreateIndex(
    'payments',
    { razorpayPaymentId: 1 },
    {
      unique: true,
      name: 'payments_rzp_pay_unique',
      partialFilterExpression: { razorpayPaymentId: { $type: 'string' } },
    }
  );
  await safeCreateIndex(
    'payments',
    { userId: 1, idempotencyKey: 1 },
    {
      unique: true,
      name: 'payments_user_idemp_unique',
      partialFilterExpression: { idempotencyKey: { $type: 'string' } },
    }
  );
  await safeCreateIndex('payments', { userId: 1, createdAt: -1 }, { name: 'payments_user_createdAt' });

  // Webhook idempotency
  await safeCreateIndex('webhookEvents', { eventId: 1 }, { unique: true, name: 'webhook_eventId_unique' });

  // Orders & Medicines & Carts
  await safeCreateIndex('medicines', { id: 1 }, { unique: true, sparse: true, name: 'medicines_id_unique' });
  await safeCreateIndex('orders', { id: 1 }, { unique: true, sparse: true, name: 'orders_id_unique' });
  await safeCreateIndex('orders', { userId: 1, createdAt: -1 }, { name: 'orders_user_createdAt' });
  await safeCreateIndex(
    'orders',
    { userId: 1, idempotencyKey: 1 },
    {
      unique: true,
      name: 'orders_user_idemp_unique',
      partialFilterExpression: { idempotencyKey: { $type: 'string' } },
    }
  );
  await safeCreateIndex('carts', { userId: 1 }, { unique: true, name: 'carts_userId_unique' });

  // Prescriptions & Medical Records
  await safeCreateIndex('prescriptions', { id: 1 }, { unique: true, sparse: true, name: 'prescriptions_id_unique' });
  await safeCreateIndex('prescriptions', { patientId: 1, createdAt: -1 }, { name: 'prescriptions_patient_createdAt' });
  await safeCreateIndex('prescriptions', { userId: 1, createdAt: -1 }, { name: 'prescriptions_user_createdAt' });
  await safeCreateIndex('medicalRecords', { id: 1 }, { unique: true, sparse: true, name: 'medicalRecords_id_unique' });
  await safeCreateIndex('medicalRecords', { patientId: 1, createdAt: -1 }, { name: 'medicalRecords_patient_createdAt' });

  // Notifications & Audit Logs & Outbox & Processed Events
  await safeCreateIndex('notifications', { userId: 1, isRead: 1, createdAt: -1 }, { name: 'notifications_user_read_createdAt' });
  await safeCreateIndex('auditLogs', { timestamp: -1 }, { name: 'auditLogs_timestamp' });
  await safeCreateIndex('processedEvents', { eventId: 1 }, { unique: true, name: 'processedEvents_eventId_unique' });
  await safeCreateIndex('outboxEvents', { status: 1, nextAttemptAt: 1 }, { name: 'outboxEvents_status_nextAttempt' });
}

export async function createAppointmentIndexes() {
  return ensureDatabaseIndexes();
}
