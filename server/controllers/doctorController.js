/**
 * Doctor Controller
 * Handles all doctor-related API endpoints with strict ownership checks.
 */

import crypto from 'crypto';
import { getDB } from '../config/mongodb.js';
import redisClient from '../config/redis.js';
import {
  createPatient,
  getPatientById,
  getPatientByUserId,
  getAllPatients,
} from '../models/patientModel.js';
import {
  getAppointmentById,
  getTodayAppointments,
  getAppointmentsByDoctorId,
  updateAppointmentStatus,
  countAppointmentsByDateRange,
  getDoctorSchedule,
} from '../models/appointmentModel.js';
import {
  createPrescription,
  getPrescriptionsByDoctorId,
} from '../models/prescriptionModel.js';
import {
  createNotification,
  getNotificationsByUserId,
  countUnreadNotifications,
} from '../models/notificationModel.js';
import { cancelAppointmentWithRefund } from '../services/appointmentService.js';
import { notify } from '../services/notificationService.js';
import { getDoctorAnalytics } from '../services/analyticsService.js';
import {
  ACTIVE_SLOT_STATUSES,
  formatTime24Hour,
  generateTimeSlots,
  isValidDate,
  isAppointmentInPast,
} from '../utils/appointmentHelpers.js';
import { normalizeEmail } from '../validation/schemas.js';

async function getCache(key) {
  try {
    if (!redisClient.isOpen) return null;
    const cached = await redisClient.get(key);
    return cached ? JSON.parse(cached) : null;
  } catch {
    return null;
  }
}

async function setCache(key, data, ttl = 30) {
  try {
    if (!redisClient.isOpen) return;
    await redisClient.setEx(key, ttl, JSON.stringify(data));
  } catch {
    // Redis optional
  }
}

async function clearCache(pattern) {
  try {
    if (!redisClient.isOpen) return;
    const keys = await redisClient.keys(pattern);
    if (keys.length > 0) await redisClient.del(keys);
  } catch {
    // Redis optional
  }
}

async function isDoctorAuthorizedForPatient(doctorId, patient) {
  if (!patient) return false;
  if (patient.doctorId === doctorId) return true;
  const db = getDB();
  const linkedAppointment = await db.collection('appointments').findOne({
    doctorId,
    $or: [{ patientId: patient.id }, { patientUserId: patient.userId }],
  });
  return Boolean(linkedAppointment);
}

/**
 * GET /api/doctor/dashboard-stats
 */
export async function getDashboardStats(req, res) {
  try {
    const doctorId = req.user.userId;
    const cacheKey = `doctor:stats:${doctorId}`;
    const cached = await getCache(cacheKey);
    if (cached) {
      return res.json({ success: true, data: cached, cached: true });
    }

    const db = getDB();
    const now = new Date();
    const today = now.toISOString().split('T')[0];

    const dayOfWeek = now.getDay();
    const diff = now.getDate() - dayOfWeek + (dayOfWeek === 0 ? -6 : 1);
    const startOfWeek = new Date(now);
    startOfWeek.setDate(diff);
    startOfWeek.setHours(0, 0, 0, 0);
    const weekStart = startOfWeek.toISOString().split('T')[0];

    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();

    const todayAppointments = await getTodayAppointments(doctorId);
    const todayPatientsCount = todayAppointments.filter((a) => a.status !== 'cancelled').length;

    const weeklyAppointmentsCount = await countAppointmentsByDateRange(doctorId, weekStart, today);

    // Compute real monthly earnings from paid/completed appointments
    const monthlyPaidAppointments = await db
      .collection('appointments')
      .find({
        doctorId,
        status: { $ne: 'cancelled' },
        $or: [{ 'payment.status': 'paid' }, { paymentStatus: 'paid' }],
        createdAt: { $gte: monthStart },
      })
      .toArray();

    const monthlyEarnings = monthlyPaidAppointments.reduce(
      (sum, apt) => sum + Number(apt.payment?.paidAmount || 500),
      0
    );

    const totalCompleted = await db
      .collection('appointments')
      .countDocuments({ doctorId, status: 'completed' });
    const totalNonCancelled = await db
      .collection('appointments')
      .countDocuments({ doctorId, status: { $ne: 'cancelled' } });

    const doctorUser = await db.collection('users').findOne({ id: doctorId }, { projection: { rating: 1 } });
    const satisfactionPercentage =
      doctorUser?.rating ? Math.round((Number(doctorUser.rating) / 5) * 100) : totalNonCancelled > 0 ? Math.round((totalCompleted / totalNonCancelled) * 100) : 100;

    const stats = {
      todayPatientsCount,
      weeklyAppointmentsCount,
      satisfactionPercentage,
      monthlyEarnings,
    };

    await setCache(cacheKey, stats, 30);
    res.json({ success: true, data: stats });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch dashboard stats' });
  }
}

/**
 * GET /api/doctor/today-appointments
 */
export async function getTodayAppointmentsHandler(req, res) {
  try {
    const appointments = await getTodayAppointments(req.user.userId);
    const formattedAppointments = appointments.map((appointment) => ({
      appointmentId: appointment.id || appointment._id?.toString(),
      id: appointment.id || appointment._id?.toString(),
      doctorId: appointment.doctorId,
      patientId: appointment.patientId,
      patientName: appointment.patientName,
      patientEmail: appointment.patientEmail,
      patientPhone: appointment.patientPhone || null,
      patientAge: appointment.patientAge || null,
      patientGender: appointment.patientGender || null,
      patientAddress: appointment.patientAddress || null,
      reason: appointment.reason || appointment.notes || '',
      doctorName: appointment.doctorName,
      doctorEmail: appointment.doctorEmail,
      date: appointment.date,
      time: appointment.time,
      type: appointment.type || 'consultation',
      status: appointment.status,
      payment: appointment.payment || {
        status: appointment.paymentStatus || 'pending',
        method: appointment.paymentMethod || null,
        transactionId: appointment.paymentId || null,
        paidAmount: appointment.payment?.paidAmount || 500,
        timestamp: appointment.transactionTime || null,
      },
      paymentStatus: appointment.paymentStatus || appointment.payment?.status || 'pending',
      paymentMethod: appointment.paymentMethod || appointment.payment?.method || null,
      paymentId: appointment.paymentId || appointment.payment?.transactionId || null,
      transactionTime: appointment.transactionTime || appointment.payment?.timestamp || null,
      location: appointment.location || null,
      notes: appointment.notes || '',
      createdAt: appointment.createdAt,
      updatedAt: appointment.updatedAt,
    }));

    res.json({ success: true, data: formattedAppointments });
  } catch (error) {
    res.status(500).json({ success: false, message: "Failed to fetch today's appointments" });
  }
}

/**
 * POST /api/doctor/add-patient
 */
export async function addPatient(req, res) {
  try {
    const doctorId = req.user.userId;
    const { name, email, mobile, gender, age, address, medicalHistory, allergies } = req.body;

    if (!name || !email) {
      return res.status(400).json({ success: false, message: 'Name and email are required' });
    }

    const normalizedEmail = normalizeEmail(email);
    const db = getDB();
    const usersCollection = db.collection('users');
    const existingUser = await usersCollection.findOne({ email: normalizedEmail });

    let patient;
    if (existingUser) {
      const existingPatient = await getPatientByUserId(existingUser.id);
      if (existingPatient) {
        return res.status(400).json({ success: false, message: 'Patient already exists' });
      }
      patient = await createPatient({
        userId: existingUser.id,
        name: existingUser.name || name.trim(),
        email: existingUser.email,
        mobile: mobile || existingUser.mobile,
        gender: gender || existingUser.gender,
        age,
        address,
        medicalHistory: medicalHistory || [],
        allergies: allergies || [],
        doctorId,
      });
    } else {
      const userId = `user_${crypto.randomUUID()}`;
      const now = new Date().toISOString();
      await usersCollection.insertOne({
        id: userId,
        name: name.trim(),
        email: normalizedEmail,
        mobile: mobile || null,
        gender: gender || null,
        role: 'patient',
        status: 'active',
        tokenVersion: 0,
        createdAt: now,
        updatedAt: now,
      });

      patient = await createPatient({
        userId,
        name: name.trim(),
        email: normalizedEmail,
        mobile,
        gender,
        age,
        address,
        medicalHistory: medicalHistory || [],
        allergies: allergies || [],
        doctorId,
      });
    }

    await createNotification({
      userId: doctorId,
      userRole: 'doctor',
      type: 'patient',
      title: 'New Patient Added',
      message: `Patient ${patient.name} has been added to your records.`,
      relatedId: patient.id,
    }).catch(() => {});

    res.status(201).json({
      success: true,
      message: 'Patient added successfully',
      data: patient,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to add patient' });
  }
}

/**
 * GET /api/doctor/patients
 */
export async function getDoctorPatients(req, res) {
  try {
    const doctorId = req.user.userId;
    const { query } = req.query;

    let patients = await getAllPatients({ doctorId });
    const appointments = await getAppointmentsByDoctorId(doctorId);
    const appointmentPatientIds = [...new Set(appointments.map((apt) => apt.patientId))];

    for (const patientId of appointmentPatientIds) {
      const patient = await getPatientById(patientId);
      if (patient && !patients.find((p) => p.id === patientId)) {
        patients.push(patient);
      }
    }

    if (query && typeof query === 'string' && query.trim()) {
      const searchTerm = query.trim().toLowerCase();
      patients = patients.filter(
        (patient) =>
          patient.name?.toLowerCase().includes(searchTerm) ||
          patient.email?.toLowerCase().includes(searchTerm) ||
          patient.mobile?.toLowerCase().includes(searchTerm)
      );
    }

    patients.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    res.json({ success: true, data: patients });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch patients' });
  }
}

/**
 * GET /api/doctor/prescriptions
 */
export async function getDoctorPrescriptions(req, res) {
  try {
    const doctorId = req.user.userId;
    const prescriptions = await getPrescriptionsByDoctorId(doctorId);
    const db = getDB();

    const patientIds = [...new Set(prescriptions.map((p) => p.patientId).filter(Boolean))];
    const patients = patientIds.length
      ? await db.collection('patients').find({ id: { $in: patientIds } }).toArray()
      : [];
    const patientMap = new Map(patients.map((p) => [p.id, p]));

    const doctor = await db.collection('users').findOne({ id: doctorId }, { projection: { name: 1 } });

    const enriched = prescriptions.map((rx) => {
      const patient = patientMap.get(rx.patientId);
      const meds = rx.medications || rx.medicines || [];
      return {
        ...rx,
        id: rx.id || rx._id,
        doctorName: rx.doctorName || doctor?.name || 'Doctor',
        patientName: rx.patientName || patient?.name || 'Patient',
        patientEmail: rx.patientEmail || patient?.email || null,
        medications: meds,
        medicines: rx.medicines || meds,
      };
    });

    res.json({ success: true, data: enriched });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch prescriptions' });
  }
}

export async function createPatientRecord(req, res) {
  return await addPatient(req, res);
}

/**
 * PUT /api/doctor/appointments/:id/prescribe
 */
export async function prescribeForAppointment(req, res) {
  try {
    const doctorId = req.user.userId;
    const { id: appointmentId } = req.params;
    const {
      symptoms,
      diagnosis,
      prescribedMedicines,
      medicines,
      medications,
      notes,
      vitalSigns,
      dosageInstructions,
      followUpDate,
    } = req.body;

    const medList = prescribedMedicines || medicines || medications;
    if (!medList || !Array.isArray(medList) || medList.length === 0) {
      return res.status(400).json({ success: false, message: 'Prescribed medicines are required' });
    }

    for (const med of medList) {
      if (!med.name || !String(med.name).trim()) {
        return res.status(400).json({
          success: false,
          message: 'Medicine name is required for all medicines',
        });
      }
      med.name = String(med.name).trim();
    }

    const appointment = await getAppointmentById(appointmentId);
    if (!appointment) {
      return res.status(404).json({ success: false, message: 'Appointment not found' });
    }
    if (appointment.doctorId !== doctorId) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to prescribe for this appointment',
      });
    }

    const db = getDB();
    const patient = await db.collection('patients').findOne({ id: appointment.patientId });
    const { createMedicalRecord } = await import('../models/medicalRecordModel.js');

    const medicalRecord = await createMedicalRecord({
      patientId: appointment.patientId,
      patientName: appointment.patientName,
      patientEmail: appointment.patientEmail,
      patientAge: patient?.age || appointment.patientAge || null,
      patientGender: patient?.gender || appointment.patientGender || null,
      doctorId: appointment.doctorId,
      doctorName: appointment.doctorName,
      appointmentId: appointment.id,
      appointmentDate: appointment.date,
      appointmentTime: appointment.time,
      diagnosis: diagnosis || null,
      symptoms: symptoms || null,
      prescribedMedicines: medList,
      dosageInstructions: dosageInstructions || null,
      followUpDate: followUpDate || null,
      notes: notes || null,
      vitalSigns: vitalSigns || {},
    });

    const prescription = await createPrescription({
      appointmentId: appointment.id,
      doctorId,
      doctorName: appointment.doctorName,
      patientId: appointment.patientId,
      userId: patient?.userId || appointment.patientUserId || null,
      patientName: appointment.patientName,
      patientEmail: appointment.patientEmail,
      medicines: medList,
      diagnosis: diagnosis || '',
      notes: notes || null,
      source: 'doctor',
      status: 'verified',
    });

    const patientNotifyUserId = patient?.userId || appointment.patientUserId || appointment.patientId;
    try {
      await notify({
        toRole: 'patient',
        userId: patientNotifyUserId,
        title: 'New Prescription Added',
        message: `New prescription has been added for your appointment on ${appointment.date} at ${appointment.time}.`,
        type: 'prescription',
        relatedId: prescription.id,
        metadata: {
          appointmentDate: appointment.date,
          appointmentTime: appointment.time,
          doctorName: appointment.doctorName,
        },
      });
    } catch {
      // non-blocking
    }

    res.status(201).json({
      success: true,
      message: 'Prescription saved successfully',
      data: {
        recordId: medicalRecord.id,
        prescriptionId: prescription.id,
        prescription,
        medicalRecord,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to save prescription' });
  }
}

export async function prescribeMedicine(req, res) {
  req.params.id = req.params.appointmentId;
  return prescribeForAppointment(req, res);
}

/**
 * PUT /api/doctor/appointments/:id/status
 */
export async function updateAppointmentStatusHandler(req, res) {
  try {
    const doctorId = req.user.userId;
    const { id } = req.params;
    const { status, notes } = req.body;

    if (!status) {
      return res.status(400).json({ success: false, message: 'Status is required' });
    }

    const validStatuses = ['scheduled', 'completed', 'cancelled', 'pending', 'confirmed', 'no-show', 'missed'];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Invalid status. Must be one of: ${validStatuses.join(', ')}`,
      });
    }

    const appointment = await getAppointmentById(id);
    if (!appointment) {
      return res.status(404).json({ success: false, message: 'Appointment not found' });
    }
    if (appointment.doctorId !== doctorId) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to update this appointment',
      });
    }

    let updatedAppointment;
    if (status === 'cancelled') {
      const result = await cancelAppointmentWithRefund({
        appointmentId: appointment.id,
        actorUserId: doctorId,
        actorRole: 'doctor',
        reason: notes || 'Cancelled by doctor',
      });
      updatedAppointment = result.appointment;
    } else {
      const updateData = {};
      if (notes) updateData.notes = notes;
      updatedAppointment = await updateAppointmentStatus(appointment.id, status, updateData);

      const patientNotifyUserId = appointment.patientUserId || appointment.patientId;
      try {
        await notify({
          toRole: 'patient',
          userId: patientNotifyUserId,
          title: 'Appointment Status Updated',
          message: `Your appointment on ${appointment.date} at ${appointment.time} is now ${status}.`,
          type: 'appointment',
          relatedId: appointment.id,
        });
      } catch {
        // non-blocking
      }
    }

    await clearCache(`doctor:today-appointments:${doctorId}`);
    await clearCache(`doctor:stats:${doctorId}`);

    res.json({
      success: true,
      message: 'Appointment updated successfully',
      data: updatedAppointment,
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Failed to update appointment status',
    });
  }
}

export async function getNotifications(req, res) {
  try {
    const doctorId = req.user.userId;
    const { unreadOnly, limit } = req.query;

    const notifications = await getNotificationsByUserId(doctorId, {
      unreadOnly: unreadOnly === 'true',
      limit: limit ? parseInt(limit, 10) : 50,
    });
    const unreadCount = await countUnreadNotifications(doctorId);

    res.json({ success: true, data: notifications, unreadCount });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch notifications' });
  }
}

/**
 * GET /api/patient/doctors/:id/slots
 */
export async function getAvailableSlots(req, res) {
  try {
    const { id } = req.params;
    const { date, timezoneOffsetMinutes } = req.query;

    if (!date || !isValidDate(String(date))) {
      return res.status(400).json({ success: false, message: 'Valid date (YYYY-MM-DD) is required' });
    }

    const db = getDB();
    const doctor = await db.collection('users').findOne({
      id,
      role: 'doctor',
      status: 'active',
    });

    if (!doctor) {
      return res.status(404).json({ success: false, message: 'Active doctor not found' });
    }

    const allSlots = generateTimeSlots('09:00', '17:00', 30);

    const bookedAppointments = await db
      .collection('appointments')
      .find({
        doctorId: id,
        date: String(date),
        status: { $in: ACTIVE_SLOT_STATUSES },
      })
      .toArray();

    const bookedTimes = new Set(
      bookedAppointments.map((app) => formatTime24Hour(app.time) || app.time)
    );

    const tzOffset =
      timezoneOffsetMinutes !== undefined ? Number(timezoneOffsetMinutes) : null;

    const slots = allSlots.map((time) => ({
      time,
      available:
        !bookedTimes.has(time) &&
        !isAppointmentInPast(String(date), time, Number.isFinite(tzOffset) ? tzOffset : null),
    }));

    res.json({ success: true, data: slots });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch slots' });
  }
}

export async function getDoctorEarningsReport(req, res) {
  try {
    const doctorId = req.user.userId;
    const { period = 'month' } = req.query;
    const db = getDB();

    const now = new Date();
    let startDate;
    switch (period) {
      case 'week':
        startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        break;
      case 'year':
        startDate = new Date(now.getFullYear(), 0, 1);
        break;
      case 'month':
      default:
        startDate = new Date(now.getFullYear(), now.getMonth(), 1);
    }

    const appointments = await db
      .collection('appointments')
      .find({
        doctorId,
        status: 'completed',
        createdAt: { $gte: startDate.toISOString() },
      })
      .toArray();

    const totalEarnings = appointments.reduce(
      (sum, apt) => sum + Number(apt.payment?.paidAmount || 500),
      0
    );

    res.json({
      success: true,
      data: {
        period,
        startDate: startDate.toISOString().split('T')[0],
        endDate: now.toISOString().split('T')[0],
        totalAppointments: appointments.length,
        totalEarnings,
        averageEarningsPerAppointment:
          appointments.length > 0 ? totalEarnings / appointments.length : 0,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch earnings report' });
  }
}

/**
 * POST /api/doctor/create-prescription
 * Accepts both `medicines` and `medications` for frontend compatibility; verifies doctor-patient relationship.
 */
export async function createPrescriptionHandler(req, res) {
  try {
    const doctorId = req.user.userId;
    const {
      patientId,
      medicines,
      medications,
      diagnosis,
      symptoms,
      dosageInstructions,
      followUpDate,
      notes,
      vitalSigns,
    } = req.body;

    const medList = medicines || medications;
    if (!patientId || !medList || !Array.isArray(medList) || medList.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Patient ID and medicines are required',
      });
    }

    const db = getDB();
    const patient = await db.collection('patients').findOne({
      $or: [{ id: patientId }, { userId: patientId }],
    });
    if (!patient) {
      return res.status(404).json({ success: false, message: 'Patient not found' });
    }

    const authorized = await isDoctorAuthorizedForPatient(doctorId, patient);
    if (!authorized) {
      return res.status(403).json({
        success: false,
        message: 'You are not authorized to prescribe for this patient',
      });
    }

    const doctor = await db.collection('users').findOne({ id: doctorId });
    if (!doctor) {
      return res.status(404).json({ success: false, message: 'Doctor not found' });
    }

    const { createMedicalRecord } = await import('../models/medicalRecordModel.js');
    const medicalRecord = await createMedicalRecord({
      patientId: patient.id,
      patientName: patient.name,
      patientEmail: patient.email,
      patientAge: patient.age || null,
      patientGender: patient.gender || null,
      doctorId,
      doctorName: doctor.name,
      appointmentId: null,
      appointmentDate: new Date().toISOString().split('T')[0],
      appointmentTime: new Date().toTimeString().split(' ')[0].substring(0, 5),
      diagnosis: diagnosis || null,
      symptoms: symptoms || null,
      prescribedMedicines: medList,
      dosageInstructions: dosageInstructions || null,
      followUpDate: followUpDate || null,
      notes: notes || null,
      vitalSigns: vitalSigns || {},
    });

    const prescription = await createPrescription({
      patientId: patient.id,
      userId: patient.userId || null,
      patientName: patient.name,
      patientEmail: patient.email,
      doctorId,
      doctorName: doctor.name,
      medicines: medList,
      diagnosis,
      notes: notes || null,
      source: 'doctor',
      status: 'verified',
    });

    await createNotification({
      userId: patient.userId || patient.id,
      userRole: 'patient',
      type: 'prescription',
      title: 'New Prescription Available',
      message: `New prescription created by ${doctor.name}.`,
      relatedId: prescription.id,
    }).catch(() => {});

    res.status(201).json({
      success: true,
      message: 'Prescription and medical record created successfully',
      data: {
        prescription,
        medicalRecord,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to create prescription' });
  }
}

export async function getDoctorScheduleHandler(req, res) {
  try {
    const { startDate, endDate } = req.query;
    if (!startDate || !endDate) {
      return res.status(400).json({
        success: false,
        message: 'Start date and end date are required',
      });
    }
    const schedule = await getDoctorSchedule(req.user.userId, startDate, endDate);
    res.json({ success: true, data: schedule });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch schedule' });
  }
}

export async function getDoctorAnalyticsHandler(req, res) {
  try {
    const analytics = await getDoctorAnalytics(req.user.userId, {
      from: req.query.from,
      to: req.query.to,
    });
    res.json({ success: true, data: analytics });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch analytics' });
  }
}

export async function exportDoctorReport(req, res) {
  try {
    const doctorId = req.user.userId;
    const { from, to, format = 'csv' } = req.query;
    if (!from || !to) {
      return res.status(400).json({ success: false, message: 'From and to dates are required' });
    }

    const db = getDB();
    const appointments = await db
      .collection('appointments')
      .find({ doctorId, date: { $gte: from, $lte: to } })
      .sort({ date: 1, time: 1 })
      .toArray();

    const appointmentIds = appointments.map((apt) => apt.id || apt._id);
    const medicalRecords = await db
      .collection('medicalRecords')
      .find({ appointmentId: { $in: appointmentIds } })
      .toArray();

    const recordsMap = {};
    medicalRecords.forEach((record) => {
      recordsMap[record.appointmentId] = record;
    });

    if (format === 'csv') {
      const csvHeaders = [
        'appointmentId',
        'patientName',
        'patientEmail',
        'date',
        'time',
        'status',
        'paidAmount',
        'paymentMethod',
        'diagnosis',
        'prescriptions',
      ];
      const csvRows = appointments.map((apt) => {
        const record = recordsMap[apt.id || apt._id];
        const paidAmount =
          apt.payment?.paidAmount || apt.payment?.amount || (apt.paymentStatus === 'paid' ? 500 : 0);
        const paymentMethod = apt.payment?.method || apt.paymentMethod || 'N/A';
        const diagnosis = record?.diagnosis || 'N/A';
        const prescriptions = record?.prescribedMedicines?.map((m) => m.name).join('; ') || 'N/A';
        return [
          apt.id || apt._id,
          apt.patientName || '',
          apt.patientEmail || '',
          apt.date || '',
          apt.time || '',
          apt.status || '',
          paidAmount,
          paymentMethod,
          diagnosis,
          prescriptions,
        ]
          .map((field) => `"${String(field).replace(/"/g, '""')}"`)
          .join(',');
      });

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="doctor-report-${from}-to-${to}.csv"`);
      res.send([csvHeaders.join(','), ...csvRows].join('\n'));
    } else if (format === 'pdf') {
      res.json({
        success: true,
        data: {
          doctorId,
          from,
          to,
          appointments: appointments.map((apt) => {
            const record = recordsMap[apt.id || apt._id];
            return {
              appointmentId: apt.id || apt._id,
              patientName: apt.patientName,
              patientEmail: apt.patientEmail,
              date: apt.date,
              time: apt.time,
              status: apt.status,
              paidAmount:
                apt.payment?.paidAmount || apt.payment?.amount || (apt.paymentStatus === 'paid' ? 500 : 0),
              paymentMethod: apt.payment?.method || apt.paymentMethod || 'N/A',
              diagnosis: record?.diagnosis || null,
              prescriptions: record?.prescribedMedicines || [],
            };
          }),
        },
      });
    } else {
      res.status(400).json({ success: false, message: 'Invalid format. Use csv or pdf' });
    }
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to export report' });
  }
}
