/**
 * Appointment Service
 * Coordinates verified-payment appointment booking, cancellation + refund, and rescheduling.
 */

import { getDB } from '../config/mongodb.js';
import {
  createAppointment,
  getAppointmentById,
  cancelAppointment,
  rescheduleAppointment,
  updateAppointmentStatus,
} from '../models/appointmentModel.js';
import {
  PAYMENT_STATUSES,
  getPaymentById,
  getPaymentByGatewayOrderId,
  consumePaymentForTransaction,
  releaseConsumedPayment,
} from '../models/paymentModel.js';
import { initiateRefund } from './paymentService.js';
import { validateAppointmentData, formatTime24Hour } from '../utils/appointmentHelpers.js';
import { createNotification } from '../models/notificationModel.js';
import { getChannel } from '../config/rabbitmq.js';

async function safeNotify(payload) {
  try {
    await createNotification(payload);
  } catch (err) {
    console.warn('⚠️ Non-blocking notification failure:', err.message);
  }
}

function safePublishEvent(routingKey, data) {
  try {
    const channel = getChannel();
    if (channel) {
      channel.publish(
        'appointment_events',
        routingKey,
        Buffer.from(JSON.stringify({ ...data, timestamp: new Date().toISOString() })),
        { persistent: true }
      );
    }
  } catch (err) {
    console.warn(`⚠️ Failed to publish ${routingKey}:`, err.message);
  }
}

/**
 * Book an appointment after verifying an authoritative PAID payment record owned by the patient.
 */
export async function bookVerifiedAppointment({
  patientUserId,
  patient,
  doctorId,
  date,
  time,
  paymentRecordId,
  paymentOrderId,
  notes,
  type = 'consultation',
  timezoneOffsetMinutes = null,
}) {
  const validation = validateAppointmentData({
    doctorId,
    date,
    time,
    timezoneOffsetMinutes,
  });

  if (!validation.valid) {
    const err = new Error(validation.errors[0]);
    err.statusCode = 400;
    throw err;
  }

  const db = getDB();
  const doctor = await db.collection('users').findOne({
    id: doctorId,
    role: 'doctor',
    status: 'active',
  });

  if (!doctor) {
    const err = new Error('Active doctor not found');
    err.statusCode = 404;
    throw err;
  }

  // Resolve and verify authoritative payment record
  let payment = null;
  if (paymentRecordId) {
    payment = await getPaymentById(paymentRecordId);
  } else if (paymentOrderId) {
    payment = await getPaymentByGatewayOrderId(paymentOrderId);
  }

  if (!payment) {
    const err = new Error('Verified payment is required before booking an appointment');
    err.statusCode = 402;
    throw err;
  }

  if (payment.userId !== patientUserId) {
    const err = new Error('Payment does not belong to the authenticated patient');
    err.statusCode = 403;
    throw err;
  }

  if (payment.purpose !== 'appointment' || (payment.doctorId && payment.doctorId !== doctorId)) {
    const err = new Error('Payment is not valid for this doctor appointment');
    err.statusCode = 400;
    throw err;
  }

  if (payment.paymentStatus !== PAYMENT_STATUSES.PAID) {
    const err = new Error(`Payment has not been completed (status: ${payment.paymentStatus})`);
    err.statusCode = 402;
    throw err;
  }

  if (payment.consumedById) {
    const err = new Error('This payment has already been used for another booking');
    err.statusCode = 409;
    throw err;
  }

  const consultationPrice = Number(doctor.consultationPrice) > 0 ? Number(doctor.consultationPrice) : 500;
  const expectedMinAmount =
    payment.paymentType === 'advance' ? Math.round(consultationPrice * 0.5) : consultationPrice;
  if (Number(payment.amount) < expectedMinAmount) {
    const err = new Error('Paid amount does not match doctor consultation fee');
    err.statusCode = 400;
    throw err;
  }

  const preAssignedAppointmentId = `apt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

  // Atomically reserve the payment so concurrent requests cannot reuse the same payment
  const reservedPayment = await consumePaymentForTransaction(
    payment.id,
    patientUserId,
    'appointment',
    preAssignedAppointmentId
  );

  if (!reservedPayment) {
    const err = new Error('Payment was already consumed or is not in a paid state');
    err.statusCode = 409;
    throw err;
  }

  let appointment;
  try {
    appointment = await createAppointment({
      id: preAssignedAppointmentId,
      doctorId,
      doctorName: doctor.name,
      doctorSpecialization: doctor.specialization || 'General Medicine',
      patientId: patient.id,
      patientUserId,
      patientName: patient.name,
      patientEmail: patient.email,
      patientPhone: patient.mobile,
      patientAge: patient.age,
      patientGender: patient.gender,
      patientAddress: patient.address,
      reason: notes,
      date,
      time: validation.canonicalTime,
      timezoneOffsetMinutes,
      type,
      status: 'confirmed',
      paymentRecordId: payment.id,
      paymentStatus: 'paid',
      paymentMethod: payment.paymentMethod,
      paymentId: payment.razorpayPaymentId || payment.id,
      razorpayOrderId: payment.razorpayOrderId,
      paidAmount: payment.amount,
      consultationPrice,
      isSimulated: Boolean(payment.isSimulated),
      transactionTime: payment.paidAt || new Date().toISOString(),
      notes: notes || '',
    });
  } catch (err) {
    // Release payment reservation if slot conflict or DB error occurred
    await releaseConsumedPayment(payment.id, preAssignedAppointmentId).catch(() => {});
    throw err;
  }

  // Non-blocking notifications & event publishing
  await Promise.all([
    safeNotify({
      userId: doctorId,
      userRole: 'doctor',
      type: 'appointment',
      title: 'New Appointment Booked',
      message: `You have a new appointment with ${patient.name} on ${date} at ${validation.canonicalTime}.`,
      relatedId: appointment.id,
    }),
    safeNotify({
      userId: patientUserId,
      userRole: 'patient',
      type: 'appointment',
      title: 'Appointment Confirmed',
      message: `Appointment confirmed with ${doctor.name} for ${date} at ${validation.canonicalTime}.`,
      relatedId: appointment.id,
    }),
    safeNotify({
      userId: 'admin',
      userRole: 'admin',
      type: 'appointment',
      title: 'New Appointment Created',
      message: `New appointment booked: ${patient.name} with ${doctor.name} on ${date} at ${validation.canonicalTime}.`,
      relatedId: appointment.id,
    }),
  ]);

  safePublishEvent('appointment.booked', {
    eventId: `apt_booked_${appointment.id}`,
    appointmentId: appointment.id,
    doctorId,
    patientId: patient.id,
    patientUserId,
    date,
    time: validation.canonicalTime,
  });

  return appointment;
}

/**
 * Cancel an appointment and trigger refund if eligible.
 */
export async function cancelAppointmentWithRefund({
  appointmentId,
  actorUserId,
  actorRole,
  patientProfileId = null,
  reason = null,
}) {
  const appointment = await getAppointmentById(appointmentId);
  if (!appointment) {
    const err = new Error('Appointment not found');
    err.statusCode = 404;
    throw err;
  }

  if (actorRole === 'patient') {
    const isOwner =
      appointment.patientUserId === actorUserId ||
      (patientProfileId && appointment.patientId === patientProfileId) ||
      appointment.patientId === actorUserId;
    if (!isOwner) {
      const err = new Error('You do not have permission to cancel this appointment');
      err.statusCode = 403;
      throw err;
    }
  } else if (actorRole === 'doctor') {
    if (appointment.doctorId !== actorUserId) {
      const err = new Error('You do not have permission to cancel this appointment');
      err.statusCode = 403;
      throw err;
    }
  } else if (actorRole !== 'admin') {
    const err = new Error('Unauthorized');
    err.statusCode = 403;
    throw err;
  }

  const cancelled = await cancelAppointment(appointment.id, actorUserId, reason);
  if (!cancelled) {
    const err = new Error('Failed to cancel appointment');
    err.statusCode = 409;
    throw err;
  }

  let refundResult = null;
  if (appointment.paymentRecordId) {
    try {
      refundResult = await initiateRefund({
        paymentId: appointment.paymentRecordId,
        requestedBy: actorUserId,
        isAdmin: actorRole === 'admin' || actorRole === 'doctor',
        reason: reason || 'Appointment cancelled',
      });
      await getDB()
        .collection('appointments')
        .updateOne(
          { id: appointment.id },
          {
            $set: {
              refundStatus: 'refunded',
              refundId: refundResult.refundId || null,
              updatedAt: new Date().toISOString(),
            },
          }
        );
    } catch (refundErr) {
      console.warn('⚠️ Appointment cancelled but refund requires attention:', refundErr.message);
      await getDB()
        .collection('appointments')
        .updateOne(
          { id: appointment.id },
          {
            $set: {
              refundStatus: 'refund_pending',
              updatedAt: new Date().toISOString(),
            },
          }
        );
    }
  }

  const patientNotifyUserId = appointment.patientUserId || actorUserId;
  await Promise.all([
    safeNotify({
      userId: appointment.doctorId,
      userRole: 'doctor',
      type: 'appointment',
      title: 'Appointment Cancelled',
      message: `Appointment with ${appointment.patientName} on ${appointment.date} at ${appointment.time} was cancelled.`,
      relatedId: appointment.id,
    }),
    safeNotify({
      userId: patientNotifyUserId,
      userRole: 'patient',
      type: 'appointment',
      title: 'Appointment Cancelled',
      message: `Your appointment on ${appointment.date} at ${appointment.time} has been cancelled.${refundResult ? ' Refund processed.' : ''}`,
      relatedId: appointment.id,
    }),
  ]);

  safePublishEvent('appointment.cancelled', {
    eventId: `apt_cancelled_${appointment.id}`,
    appointmentId: appointment.id,
    doctorId: appointment.doctorId,
    patientId: appointment.patientId,
  });

  return { appointment: cancelled, refund: refundResult };
}

/**
 * Reschedule an appointment with ownership, past-time, and slot conflict validation.
 */
export async function rescheduleAuthorizedAppointment({
  appointmentId,
  actorUserId,
  actorRole,
  patientProfileId = null,
  newDate,
  newTime,
  timezoneOffsetMinutes = null,
}) {
  const appointment = await getAppointmentById(appointmentId);
  if (!appointment) {
    const err = new Error('Appointment not found');
    err.statusCode = 404;
    throw err;
  }

  if (actorRole === 'patient') {
    const isOwner =
      appointment.patientUserId === actorUserId ||
      (patientProfileId && appointment.patientId === patientProfileId) ||
      appointment.patientId === actorUserId;
    if (!isOwner) {
      const err = new Error('You do not have permission to reschedule this appointment');
      err.statusCode = 403;
      throw err;
    }
  } else if (actorRole === 'doctor' && appointment.doctorId !== actorUserId) {
    const err = new Error('You do not have permission to reschedule this appointment');
    err.statusCode = 403;
    throw err;
  }

  const validation = validateAppointmentData({
    doctorId: appointment.doctorId,
    date: newDate,
    time: newTime,
    timezoneOffsetMinutes,
  });
  if (!validation.valid) {
    const err = new Error(validation.errors[0]);
    err.statusCode = 400;
    throw err;
  }

  const updated = await rescheduleAppointment(
    appointment.id,
    newDate,
    validation.canonicalTime,
    actorUserId,
    timezoneOffsetMinutes
  );

  const patientNotifyUserId = appointment.patientUserId || actorUserId;
  await Promise.all([
    safeNotify({
      userId: appointment.doctorId,
      userRole: 'doctor',
      type: 'appointment',
      title: 'Appointment Rescheduled',
      message: `Appointment with ${appointment.patientName} rescheduled to ${newDate} at ${validation.canonicalTime}.`,
      relatedId: appointment.id,
    }),
    safeNotify({
      userId: patientNotifyUserId,
      userRole: 'patient',
      type: 'appointment',
      title: 'Appointment Rescheduled',
      message: `Your appointment has been rescheduled to ${newDate} at ${validation.canonicalTime}.`,
      relatedId: appointment.id,
    }),
  ]);

  safePublishEvent('appointment.rescheduled', {
    eventId: `apt_rescheduled_${appointment.id}_${Date.now()}`,
    appointmentId: appointment.id,
    doctorId: appointment.doctorId,
    newDate,
    newTime: validation.canonicalTime,
  });

  return updated;
}

export { updateAppointmentStatus, formatTime24Hour };
