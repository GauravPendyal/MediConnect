/**
 * Appointment Model
 * Atomic slot reservation, strict state machine, and timezone-safe scheduling.
 */

import crypto from 'crypto';
import { ObjectId } from 'mongodb';
import { getDB } from '../config/mongodb.js';
import {
  ACTIVE_SLOT_STATUSES,
  canTransitionAppointmentStatus,
  formatTime24Hour,
  buildAppointmentUtcDate,
} from '../utils/appointmentHelpers.js';

export function getAppointmentsCollection() {
  return getDB().collection('appointments');
}

function buildAppointmentIdFilter(appointmentId) {
  const filters = [{ id: appointmentId }];
  if (typeof appointmentId === 'string' && ObjectId.isValid(appointmentId) && appointmentId.length === 24) {
    filters.push({ _id: new ObjectId(appointmentId) });
  }
  filters.push({ _id: appointmentId });
  return { $or: filters };
}

/**
 * Check if a doctor time slot is available (supporting both 24h canonical and legacy 12h formats).
 */
export async function checkSlotAvailability(doctorId, date, time, excludeAppointmentId = null) {
  const collection = getAppointmentsCollection();
  const canonical = formatTime24Hour(time) || time;

  const query = {
    doctorId,
    date,
    time: canonical,
    status: { $in: ACTIVE_SLOT_STATUSES },
  };

  if (excludeAppointmentId) {
    query.id = { $ne: excludeAppointmentId };
    if (ObjectId.isValid(excludeAppointmentId) && String(excludeAppointmentId).length === 24) {
      query._id = { $ne: new ObjectId(excludeAppointmentId) };
    }
  }

  const conflict = await collection.findOne(query);
  return {
    available: !conflict,
    conflict: conflict || null,
  };
}

/**
 * Create an appointment atomically.
 * Relies on the unique partial index `doctor_appointment_slot_unique` on (doctorId, date, time)
 * to prevent concurrent double booking at the database level.
 */
export async function createAppointment(appointmentData) {
  const collection = getAppointmentsCollection();
  const canonicalTime = formatTime24Hour(appointmentData.time);
  if (!canonicalTime) {
    const err = new Error('Invalid appointment time format');
    err.statusCode = 400;
    throw err;
  }

  // Fast pre-check (non-authoritative; unique index is authoritative under concurrency)
  const { available, conflict } = await checkSlotAvailability(
    appointmentData.doctorId,
    appointmentData.date,
    canonicalTime
  );

  if (!available) {
    const error = new Error('This slot is already booked. Please choose another slot.');
    error.code = 'SLOT_CONFLICT';
    error.statusCode = 409;
    error.conflict = conflict;
    throw error;
  }

  const now = new Date().toISOString();
  const appointmentId = appointmentData.id || `apt_${crypto.randomUUID()}`;
  const scheduledUtc = buildAppointmentUtcDate(
    appointmentData.date,
    canonicalTime,
    appointmentData.timezoneOffsetMinutes
  );

  const appointment = {
    id: appointmentId,
    doctorId: appointmentData.doctorId,
    doctorName: appointmentData.doctorName,
    doctorSpecialization: appointmentData.doctorSpecialization || 'General Medicine',
    patientId: appointmentData.patientId,
    patientUserId: appointmentData.patientUserId || null,
    patientName: appointmentData.patientName,
    patientEmail: appointmentData.patientEmail,
    patientPhone: appointmentData.patientPhone || null,
    patientAge: appointmentData.patientAge || null,
    patientGender: appointmentData.patientGender || null,
    patientAddress: appointmentData.patientAddress || null,
    reason: appointmentData.reason || appointmentData.notes || '',
    date: appointmentData.date,
    time: canonicalTime,
    scheduledAtUtc: scheduledUtc ? scheduledUtc.toISOString() : null,
    timezoneOffsetMinutes:
      typeof appointmentData.timezoneOffsetMinutes === 'number'
        ? appointmentData.timezoneOffsetMinutes
        : null,
    type: appointmentData.type || 'consultation',
    status: appointmentData.status || 'confirmed',
    paymentRecordId: appointmentData.paymentRecordId || null,
    payment: {
      status: appointmentData.paymentStatus || 'paid',
      method: appointmentData.paymentMethod || 'razorpay',
      transactionId: appointmentData.paymentId || null,
      razorpayOrderId: appointmentData.razorpayOrderId || null,
      paidAmount: Number(appointmentData.paidAmount || 0),
      consultationFee: Number(appointmentData.consultationPrice || appointmentData.paidAmount || 0),
      isSimulated: Boolean(appointmentData.isSimulated),
      timestamp: appointmentData.transactionTime || now,
      currency: 'INR',
    },
    paymentStatus: appointmentData.paymentStatus || 'paid',
    paymentMethod: appointmentData.paymentMethod || 'razorpay',
    paymentId: appointmentData.paymentId || null,
    transactionTime: appointmentData.transactionTime || now,
    refundStatus: null,
    location: appointmentData.location || null,
    notes: appointmentData.notes || '',
    createdAt: now,
    updatedAt: now,
  };

  try {
    await collection.insertOne(appointment);
    return appointment;
  } catch (err) {
    if (err?.code === 11000) {
      const conflictError = new Error('This slot is already booked. Please choose another slot.');
      conflictError.code = 'SLOT_CONFLICT';
      conflictError.statusCode = 409;
      throw conflictError;
    }
    throw err;
  }
}

export async function getAppointmentById(appointmentId) {
  if (!appointmentId) return null;
  return await getAppointmentsCollection().findOne(buildAppointmentIdFilter(appointmentId));
}

export async function getAppointmentsByDoctorId(doctorId, filters = {}) {
  return await getAppointmentsCollection()
    .find({ doctorId, ...filters })
    .sort({ date: 1, time: 1 })
    .toArray();
}

export async function getTodayAppointments(doctorId) {
  const today = new Date().toISOString().split('T')[0];
  return await getAppointmentsCollection()
    .find({ doctorId, date: today })
    .sort({ time: 1 })
    .toArray();
}

/**
 * Update appointment status with explicit transition enforcement.
 */
export async function updateAppointmentStatus(appointmentId, nextStatus, updateData = {}) {
  if (!appointmentId) return null;
  const collection = getAppointmentsCollection();
  const existing = await getAppointmentById(appointmentId);
  if (!existing) return null;

  if (!canTransitionAppointmentStatus(existing.status, nextStatus)) {
    const err = new Error(`Invalid status transition from '${existing.status}' to '${nextStatus}'`);
    err.code = 'INVALID_STATUS_TRANSITION';
    err.statusCode = 400;
    throw err;
  }

  return await collection.findOneAndUpdate(
    { id: existing.id, status: existing.status },
    {
      $set: {
        status: nextStatus,
        updatedAt: new Date().toISOString(),
        ...updateData,
      },
    },
    { returnDocument: 'after' }
  );
}

/**
 * Cancel appointment atomically if in a cancellable state.
 */
export async function cancelAppointment(appointmentId, cancelledBy, cancellationReason = null) {
  if (!appointmentId) return null;
  const collection = getAppointmentsCollection();
  const existing = await getAppointmentById(appointmentId);
  if (!existing) return null;

  if (!canTransitionAppointmentStatus(existing.status, 'cancelled')) {
    const err = new Error(`Cannot cancel appointment in '${existing.status}' status`);
    err.code = 'INVALID_STATUS_TRANSITION';
    err.statusCode = 400;
    throw err;
  }

  const now = new Date().toISOString();
  return await collection.findOneAndUpdate(
    { id: existing.id, status: existing.status },
    {
      $set: {
        status: 'cancelled',
        cancelledBy,
        cancellationReason: cancellationReason || null,
        cancelledAt: now,
        updatedAt: now,
      },
    },
    { returnDocument: 'after' }
  );
}

/**
 * Reschedule appointment atomically; relies on unique slot index to reject concurrent races.
 */
export async function rescheduleAppointment(
  appointmentId,
  newDate,
  newTime,
  rescheduledBy,
  timezoneOffsetMinutes = null
) {
  const collection = getAppointmentsCollection();
  const appointment = await getAppointmentById(appointmentId);
  if (!appointment) {
    const err = new Error('Appointment not found');
    err.statusCode = 404;
    throw err;
  }

  if (!canTransitionAppointmentStatus(appointment.status, 'rescheduled')) {
    const err = new Error(`Cannot reschedule appointment in '${appointment.status}' status`);
    err.code = 'INVALID_STATUS_TRANSITION';
    err.statusCode = 400;
    throw err;
  }

  const canonicalTime = formatTime24Hour(newTime);
  if (!canonicalTime) {
    const err = new Error('Invalid time format');
    err.statusCode = 400;
    throw err;
  }

  const { available, conflict } = await checkSlotAvailability(
    appointment.doctorId,
    newDate,
    canonicalTime,
    appointment.id
  );

  if (!available) {
    const error = new Error('This slot is already booked. Please choose another slot.');
    error.code = 'SLOT_CONFLICT';
    error.statusCode = 409;
    error.conflict = conflict;
    throw error;
  }

  const scheduledUtc = buildAppointmentUtcDate(newDate, canonicalTime, timezoneOffsetMinutes);
  const now = new Date().toISOString();

  try {
    const updated = await collection.findOneAndUpdate(
      { id: appointment.id, status: appointment.status },
      {
        $set: {
          date: newDate,
          time: canonicalTime,
          scheduledAtUtc: scheduledUtc ? scheduledUtc.toISOString() : null,
          status: 'rescheduled',
          previousDate: appointment.date,
          previousTime: appointment.time,
          rescheduledBy,
          rescheduledAt: now,
          updatedAt: now,
        },
      },
      { returnDocument: 'after' }
    );
    return updated;
  } catch (err) {
    if (err?.code === 11000) {
      const conflictError = new Error('This slot is already booked. Please choose another slot.');
      conflictError.code = 'SLOT_CONFLICT';
      conflictError.statusCode = 409;
      throw conflictError;
    }
    throw err;
  }
}

export async function getDoctorSchedule(doctorId, startDate, endDate) {
  return await getAppointmentsCollection()
    .find({
      doctorId,
      date: { $gte: startDate, $lte: endDate },
      status: { $nin: ['cancelled'] },
    })
    .sort({ date: 1, time: 1 })
    .toArray();
}

export async function countAppointmentsByDateRange(doctorId, startDate, endDate) {
  return await getAppointmentsCollection().countDocuments({
    doctorId,
    date: { $gte: startDate, $lte: endDate },
    status: { $nin: ['cancelled'] },
  });
}

export async function getAppointmentsByPatientId(patientId, filters = {}) {
  return await getAppointmentsCollection()
    .find({ patientId, ...filters })
    .sort({ date: 1, time: 1 })
    .toArray();
}

export async function getAllAppointments(filters = {}) {
  return await getAppointmentsCollection().find(filters).sort({ createdAt: -1 }).toArray();
}
