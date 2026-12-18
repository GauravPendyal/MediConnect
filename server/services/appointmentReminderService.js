/**
 * Appointment Reminder Service
 * Checks upcoming appointments with singleton scheduler lifecycle and timezone-safe timestamps.
 */

import { getDB, isMongoConnected } from '../config/mongodb.js';
import { createNotification } from '../models/notificationModel.js';
import { ACTIVE_SLOT_STATUSES, formatTime24Hour, buildAppointmentUtcDate } from '../utils/appointmentHelpers.js';

let reminderInterval = null;
let isChecking = false;

export async function checkAndSendReminders() {
  if (!isMongoConnected() || isChecking) return { sent: 0 };
  isChecking = true;

  try {
    const db = getDB();
    const appointmentsCollection = db.collection('appointments');
    const now = new Date();
    const today = now.toISOString().split('T')[0];

    const appointments = await appointmentsCollection
      .find({
        date: { $gte: today },
        status: { $in: ACTIVE_SLOT_STATUSES.filter((s) => s !== 'pending') },
      })
      .limit(200)
      .toArray();

    let sent = 0;

    for (const apt of appointments) {
      const canonical = formatTime24Hour(apt.time);
      const aptUtc = apt.scheduledAtUtc
        ? new Date(apt.scheduledAtUtc)
        : buildAppointmentUtcDate(apt.date, canonical, apt.timezoneOffsetMinutes);

      if (!aptUtc || Number.isNaN(aptUtc.getTime())) continue;
      const diffMinutes = (aptUtc.getTime() - now.getTime()) / 60000;

      // Patient reminder (0 to 60 minutes before)
      if (!apt.patientReminderSent && diffMinutes >= 0 && diffMinutes <= 60) {
        const patient = await db.collection('patients').findOne({ id: apt.patientId });
        const targetUserId = apt.patientUserId || patient?.userId || apt.patientId;
        if (targetUserId) {
          await createNotification({
            userId: targetUserId,
            userRole: 'patient',
            type: 'reminder',
            title: 'Appointment Reminder',
            message: `Your appointment with ${apt.doctorName} is coming up at ${apt.time}.`,
            relatedId: apt.id,
          }).catch(() => {});
          await appointmentsCollection.updateOne(
            { id: apt.id },
            { $set: { patientReminderSent: true } }
          );
          sent++;
        }
      }

      // Doctor reminder (0 to 15 minutes before)
      if (!apt.doctorReminderSent && diffMinutes >= 0 && diffMinutes <= 15) {
        await createNotification({
          userId: apt.doctorId,
          userRole: 'doctor',
          type: 'reminder',
          title: 'Appointment Reminder',
          message: `You have an appointment with ${apt.patientName} in ~15 minutes (${apt.time}).`,
          relatedId: apt.id,
        }).catch(() => {});
        await appointmentsCollection.updateOne(
          { id: apt.id },
          { $set: { doctorReminderSent: true } }
        );
        sent++;
      }
    }

    return { sent };
  } catch (error) {
    console.error('Error checking reminders:', error.message);
    return { sent: 0, error: error.message };
  } finally {
    isChecking = false;
  }
}

export function startReminderScheduler(intervalMs = 5 * 60 * 1000) {
  if (reminderInterval) {
    return reminderInterval;
  }
  checkAndSendReminders().catch(() => {});
  reminderInterval = setInterval(() => {
    checkAndSendReminders().catch(() => {});
  }, intervalMs);
  if (typeof reminderInterval.unref === 'function') {
    reminderInterval.unref();
  }
  return reminderInterval;
}

export function stopReminderScheduler() {
  if (reminderInterval) {
    clearInterval(reminderInterval);
    reminderInterval = null;
  }
}
