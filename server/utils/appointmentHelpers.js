/**
 * Appointment Helper Utilities
 * Canonical time normalization, timezone-safe parsing, and validation.
 */

export const VALID_APPOINTMENT_STATUSES = [
  'pending',
  'confirmed',
  'scheduled',
  'rescheduled',
  'completed',
  'cancelled',
  'no-show',
  'missed',
];

export const ACTIVE_SLOT_STATUSES = ['pending', 'confirmed', 'scheduled', 'rescheduled'];

export const APPOINTMENT_TRANSITIONS = {
  pending: ['confirmed', 'scheduled', 'cancelled'],
  confirmed: ['scheduled', 'rescheduled', 'completed', 'cancelled', 'no-show', 'missed'],
  scheduled: ['rescheduled', 'completed', 'cancelled', 'no-show', 'missed'],
  rescheduled: ['confirmed', 'scheduled', 'completed', 'cancelled', 'no-show', 'missed'],
  completed: [],
  cancelled: [],
  'no-show': [],
  missed: [],
};

export function canTransitionAppointmentStatus(currentStatus, nextStatus) {
  if (!currentStatus || !nextStatus) return false;
  if (currentStatus === nextStatus) return true;
  const allowed = APPOINTMENT_TRANSITIONS[currentStatus] || [];
  return allowed.includes(nextStatus);
}

/**
 * Normalize time strings like "9:00 AM", "02:30 PM", or "14:30" into canonical 24-hour "HH:MM".
 */
export function formatTime24Hour(time) {
  if (!time || typeof time !== 'string') return '';
  const trimmed = time.trim();

  const match24 = trimmed.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (match24) {
    return `${String(Number(match24[1])).padStart(2, '0')}:${match24[2]}`;
  }

  const match12 = trimmed.match(/^(\d{1,2}):([0-5]\d)\s*(AM|PM)$/i);
  if (match12) {
    let hours = parseInt(match12[1], 10);
    const minutes = match12[2];
    const period = match12[3].toUpperCase();
    if (hours < 1 || hours > 12) return '';
    if (period === 'PM' && hours !== 12) hours += 12;
    if (period === 'AM' && hours === 12) hours = 0;
    return `${String(hours).padStart(2, '0')}:${minutes}`;
  }

  return '';
}

export function formatTime12Hour(time) {
  const canonical = formatTime24Hour(time);
  if (!canonical) return '';
  const [hours, minutes] = canonical.split(':').map(Number);
  const period = hours >= 12 ? 'PM' : 'AM';
  const displayHours = hours % 12 || 12;
  return `${displayHours}:${String(minutes).padStart(2, '0')} ${period}`;
}

export function isValidDate(date) {
  if (!date || typeof date !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date.trim())) return false;
  const [y, m, d] = date.trim().split('-').map(Number);
  const parsed = new Date(Date.UTC(y, m - 1, d));
  return (
    parsed.getUTCFullYear() === y &&
    parsed.getUTCMonth() === m - 1 &&
    parsed.getUTCDate() === d
  );
}

export function isValidTime(time) {
  return Boolean(formatTime24Hour(time));
}

/**
 * Convert YYYY-MM-DD + HH:MM + optional client timezone offset (Date.getTimezoneOffset() minutes)
 * to an exact UTC Date object.
 */
export function buildAppointmentUtcDate(date, time24, timezoneOffsetMinutes = null) {
  const canonical = formatTime24Hour(time24);
  if (!isValidDate(date) || !canonical) return null;
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = canonical.split(':').map(Number);

  if (typeof timezoneOffsetMinutes === 'number' && Number.isFinite(timezoneOffsetMinutes)) {
    const utcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0) + timezoneOffsetMinutes * 60 * 1000;
    return new Date(utcMs);
  }

  // Fallback to local server time if timezone offset wasn't passed
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

export function isAppointmentInPast(date, time, timezoneOffsetMinutes = null, now = new Date()) {
  const utcDate = buildAppointmentUtcDate(date, time, timezoneOffsetMinutes);
  if (!utcDate) return true;
  return utcDate.getTime() <= now.getTime();
}

export function isWithinWorkingHours(time, startHour = 9, endHour = 17) {
  const canonical = formatTime24Hour(time);
  if (!canonical) return false;
  const [hours, minutes] = canonical.split(':').map(Number);
  const totalMinutes = hours * 60 + minutes;
  return totalMinutes >= startHour * 60 && totalMinutes < endHour * 60;
}

export function validateAppointmentData(data) {
  const errors = [];

  if (!data.doctorId) {
    errors.push('Doctor ID is required');
  }
  if (!data.date || !isValidDate(data.date)) {
    errors.push('Valid date (YYYY-MM-DD) is required');
  }
  const canonicalTime = formatTime24Hour(data.time);
  if (!canonicalTime) {
    errors.push('Valid time (HH:MM or HH:MM AM/PM) is required');
  } else if (!isWithinWorkingHours(canonicalTime)) {
    errors.push('Appointment time must be within working hours (09:00 - 17:00)');
  }

  if (isValidDate(data.date) && canonicalTime) {
    if (isAppointmentInPast(data.date, canonicalTime, data.timezoneOffsetMinutes)) {
      errors.push('Cannot book or reschedule appointments in the past');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    canonicalTime,
  };
}

export function generateTimeSlots(startTime = '09:00', endTime = '17:00', interval = 30) {
  const slots = [];
  const [startHours, startMinutes] = startTime.split(':').map(Number);
  const [endHours, endMinutes] = endTime.split(':').map(Number);

  let currentMinutes = startHours * 60 + startMinutes;
  const endTotalMinutes = endHours * 60 + endMinutes;

  while (currentMinutes < endTotalMinutes) {
    const hours = Math.floor(currentMinutes / 60);
    const minutes = currentMinutes % 60;
    slots.push(`${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`);
    currentMinutes += interval;
  }

  return slots;
}

export default {
  VALID_APPOINTMENT_STATUSES,
  ACTIVE_SLOT_STATUSES,
  APPOINTMENT_TRANSITIONS,
  canTransitionAppointmentStatus,
  formatTime24Hour,
  formatTime12Hour,
  isValidDate,
  isValidTime,
  buildAppointmentUtcDate,
  isAppointmentInPast,
  isWithinWorkingHours,
  validateAppointmentData,
  generateTimeSlots,
};
