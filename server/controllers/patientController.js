/**
 * Patient Controller
 * Handles patient-related API endpoints with ownership enforcement and verified payments.
 */

import { getDB } from '../config/mongodb.js';
import { getAppointmentsByPatientId } from '../models/appointmentModel.js';
import {
  getNotificationsByUserId,
  countUnreadNotifications,
  markNotificationAsRead,
  markAllNotificationsAsRead,
} from '../models/notificationModel.js';
import { getOrCreatePatient } from '../models/patientModel.js';
import {
  bookVerifiedAppointment,
  cancelAppointmentWithRefund,
  rescheduleAuthorizedAppointment,
} from '../services/appointmentService.js';
import { changeUserPassword } from '../services/authService.js';
import { escapeRegex } from '../middleware/validate.js';

/**
 * GET /api/patient/doctors & /api/patient/doctors/public
 */
export async function getAllDoctors(req, res) {
  try {
    const { category, search } = req.query;
    const db = getDB();
    const usersCollection = db.collection('users');

    const query = {
      role: 'doctor',
      status: 'active',
    };

    const categoryMap = {
      Cardiology: 'Cardiology',
      Dermatology: 'Dermatology',
      Orthopedics: 'Orthopedics',
      'General Medicine': 'General Medicine',
      'General Health checkup': 'General Medicine',
    };

    if (category && categoryMap[category]) {
      query.specialization = categoryMap[category];
    }

    if (search && typeof search === 'string' && search.trim()) {
      const safe = escapeRegex(search.trim().slice(0, 100));
      query.$or = [
        { name: { $regex: safe, $options: 'i' } },
        { specialization: { $regex: safe, $options: 'i' } },
      ];
    }

    const doctors = await usersCollection
      .find(query, {
        projection: {
          password: 0,
          email: 0,
          mobile: 0,
          resetPasswordTokenHash: 0,
          tokenVersion: 0,
        },
      })
      .toArray();

    const enhancedDoctors = doctors.map((doctor) => ({
      id: doctor.id,
      name: doctor.name || 'Dr. Unknown',
      specialization: doctor.specialization || 'General Medicine',
      experience: doctor.experience || '5+ years',
      rating: doctor.rating || 4.5,
      consultationPrice: doctor.consultationPrice || 500,
      location: doctor.location || 'MediConnect Clinic',
      image:
        doctor.image ||
        `/api/images/doctor/${doctor.id}?specialization=${encodeURIComponent(
          doctor.specialization || 'General Medicine'
        )}`,
      availability: doctor.availability || ['Mon 9:00 AM', 'Wed 2:00 PM', 'Fri 10:00 AM'],
      about: doctor.about || `${doctor.specialization || 'General Medicine'} specialist`,
    }));

    res.json({
      success: true,
      data: enhancedDoctors,
    });
  } catch (error) {
    console.error('Get doctors error:', error.message);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch doctors',
    });
  }
}

/**
 * POST /api/patient/appointments
 * Book appointment strictly using backend-verified payment and atomic slot locking.
 */
export async function bookAppointment(req, res) {
  try {
    const patientUserId = req.user.userId;
    const patient = await getOrCreatePatient(patientUserId);

    const appointment = await bookVerifiedAppointment({
      patientUserId,
      patient,
      doctorId: req.body.doctorId,
      date: req.body.date,
      time: req.body.time,
      paymentRecordId: req.body.paymentRecordId,
      paymentOrderId: req.body.paymentOrderId,
      notes: req.body.notes,
      type: req.body.type,
      timezoneOffsetMinutes: req.body.timezoneOffsetMinutes,
    });

    res.status(201).json({
      success: true,
      message: 'Payment Verified — Appointment Confirmed',
      data: appointment,
    });
  } catch (error) {
    const status = error.code === 'SLOT_CONFLICT' ? 409 : error.statusCode || 500;
    res.status(status).json({
      success: false,
      message: error.message || 'Failed to book appointment',
    });
  }
}

/**
 * GET /api/patient/appointments
 */
export async function getPatientAppointments(req, res) {
  try {
    const patientUserId = req.user.userId;
    const patient = await getOrCreatePatient(patientUserId);

    const appointments = await getAppointmentsByPatientId(patient.id);
    appointments.sort((a, b) => {
      const dateA = new Date(`${a.date}T${a.time.length === 5 ? a.time : '00:00'}`);
      const dateB = new Date(`${b.date}T${b.time.length === 5 ? b.time : '00:00'}`);
      return dateA - dateB;
    });

    const formattedAppointments = appointments.map((apt) => ({
      ...apt,
      id: apt.id || apt._id?.toString() || apt._id,
    }));

    res.json({
      success: true,
      data: formattedAppointments,
    });
  } catch (error) {
    console.error('Get appointments error:', error.message);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch appointments',
    });
  }
}

/**
 * GET /api/patient/notifications
 */
export async function getPatientNotifications(req, res) {
  try {
    const patientUserId = req.user.userId;
    const { unreadOnly, limit } = req.query;

    const notifications = await getNotificationsByUserId(patientUserId, {
      unreadOnly: unreadOnly === 'true',
      limit: limit ? parseInt(limit, 10) : 50,
    });

    const unreadCount = await countUnreadNotifications(patientUserId);

    res.json({
      success: true,
      data: notifications,
      unreadCount,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch notifications',
    });
  }
}

/**
 * PUT /api/patient/notifications/:id/read
 */
export async function markPatientNotificationAsRead(req, res) {
  try {
    const { id } = req.params;
    const success = await markNotificationAsRead(id, req.user.userId, 'patient');

    if (success) {
      res.json({
        success: true,
        message: 'Notification marked as read',
      });
    } else {
      res.status(404).json({
        success: false,
        message: 'Notification not found',
      });
    }
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to mark notification as read',
    });
  }
}

/**
 * PUT /api/patient/notifications/read-all
 */
export async function markAllPatientNotificationsAsRead(req, res) {
  try {
    const count = await markAllNotificationsAsRead(req.user.userId);
    res.json({
      success: true,
      message: `${count} notifications marked as read`,
      count,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to mark all notifications as read',
    });
  }
}

/**
 * GET /api/patient/profile
 */
export async function getPatientProfile(req, res) {
  try {
    const patient = await getOrCreatePatient(req.user.userId);
    res.json({
      success: true,
      data: patient,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch profile',
    });
  }
}

/**
 * PUT /api/patient/profile
 */
export async function updatePatientProfile(req, res) {
  try {
    const patientUserId = req.user.userId;
    const {
      name,
      mobile,
      address,
      gender,
      age,
      profilePhoto,
      bloodType,
      emergencyContact,
      dateOfBirth,
      healthMetrics,
      privacySettings,
    } = req.body;
    const db = getDB();

    const usersCollection = db.collection('users');
    const updateData = { updatedAt: new Date().toISOString() };

    if (name && typeof name === 'string') updateData.name = name.trim();
    if (mobile !== undefined) updateData.mobile = mobile ? String(mobile).trim() : null;
    if (gender && typeof gender === 'string') updateData.gender = gender.trim();
    if (profilePhoto !== undefined) updateData.profilePhoto = profilePhoto;

    await usersCollection.updateOne({ id: patientUserId }, { $set: updateData });

    await getOrCreatePatient(patientUserId);

    const patientsCollection = db.collection('patients');
    const patientUpdate = { updatedAt: new Date().toISOString() };
    if (name && typeof name === 'string') patientUpdate.name = name.trim();
    if (mobile !== undefined) patientUpdate.mobile = mobile ? String(mobile).trim() : null;
    if (address !== undefined) patientUpdate.address = address ? String(address).trim() : null;
    if (gender && typeof gender === 'string') patientUpdate.gender = gender.trim();
    if (age !== undefined && age !== '') patientUpdate.age = parseInt(age, 10);
    if (bloodType) patientUpdate.bloodType = bloodType;
    if (emergencyContact) patientUpdate.emergencyContact = emergencyContact;
    if (dateOfBirth) patientUpdate.dateOfBirth = dateOfBirth;
    if (profilePhoto !== undefined) patientUpdate.profilePhoto = profilePhoto;

    if (healthMetrics && typeof healthMetrics === 'object') {
      patientUpdate.healthMetrics = {
        height: healthMetrics.height ? parseFloat(healthMetrics.height) : null,
        weight: healthMetrics.weight ? parseFloat(healthMetrics.weight) : null,
        bloodPressure: healthMetrics.bloodPressure || null,
        heartRate: healthMetrics.heartRate ? parseInt(healthMetrics.heartRate, 10) : null,
        temperature: healthMetrics.temperature ? parseFloat(healthMetrics.temperature) : null,
        allergies: healthMetrics.allergies || null,
        chronicConditions: healthMetrics.chronicConditions || null,
        currentMedications: healthMetrics.currentMedications || null,
      };
    }

    if (privacySettings && typeof privacySettings === 'object') {
      patientUpdate.privacySettings = {
        profileVisibility: privacySettings.profileVisibility || 'private',
        shareMedicalRecords: Boolean(privacySettings.shareMedicalRecords),
        allowDoctorAccess:
          privacySettings.allowDoctorAccess !== undefined
            ? Boolean(privacySettings.allowDoctorAccess)
            : true,
      };
    }

    await patientsCollection.updateOne({ userId: patientUserId }, { $set: patientUpdate });

    const updatedUser = await usersCollection.findOne(
      { id: patientUserId },
      { projection: { password: 0, resetPasswordTokenHash: 0 } }
    );

    res.json({
      success: true,
      message: 'Profile updated successfully',
      data: updatedUser,
    });
  } catch (error) {
    console.error('Update profile error:', error.message);
    res.status(500).json({
      success: false,
      message: 'Failed to update profile',
    });
  }
}

/**
 * PUT /api/patient/password
 */
export async function changePassword(req, res) {
  try {
    const { currentPassword, newPassword } = req.body;
    const result = await changeUserPassword(req.user.userId, currentPassword, newPassword);

    res.json({
      success: true,
      message: 'Password changed successfully',
      data: result,
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Failed to change password',
    });
  }
}

/**
 * PUT /api/patient/appointments/:id/cancel
 */
export async function cancelPatientAppointment(req, res) {
  try {
    const patientUserId = req.user.userId;
    const { id } = req.params;
    const { reason } = req.body || {};

    const patient = await getOrCreatePatient(patientUserId);
    const result = await cancelAppointmentWithRefund({
      appointmentId: id,
      actorUserId: patientUserId,
      actorRole: 'patient',
      patientProfileId: patient.id,
      reason,
    });

    res.json({
      success: true,
      message: 'Appointment cancelled successfully',
      data: result.appointment,
      refund: result.refund,
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Failed to cancel appointment',
    });
  }
}

/**
 * PUT /api/patient/appointments/:id/reschedule
 */
export async function reschedulePatientAppointment(req, res) {
  try {
    const patientUserId = req.user.userId;
    const { id } = req.params;
    const { newDate, newTime, timezoneOffsetMinutes } = req.body;

    const patient = await getOrCreatePatient(patientUserId);
    const updatedAppointment = await rescheduleAuthorizedAppointment({
      appointmentId: id,
      actorUserId: patientUserId,
      actorRole: 'patient',
      patientProfileId: patient.id,
      newDate,
      newTime,
      timezoneOffsetMinutes,
    });

    res.json({
      success: true,
      message: 'Appointment rescheduled successfully',
      data: updatedAppointment,
    });
  } catch (error) {
    const status = error.code === 'SLOT_CONFLICT' ? 409 : error.statusCode || 500;
    res.status(status).json({
      success: false,
      message: error.message || 'Failed to reschedule appointment',
    });
  }
}

/**
 * GET /api/patient/medical-records
 */
export async function getPatientMedicalRecords(req, res) {
  try {
    const patient = await getOrCreatePatient(req.user.userId);
    const { getMedicalRecordsByPatientId, getPatientTreatmentSummary } = await import(
      '../models/medicalRecordModel.js'
    );

    const medicalRecords = await getMedicalRecordsByPatientId(patient.id, {
      sortBy: 'createdAt',
      sortOrder: -1,
    });
    const treatmentSummary = await getPatientTreatmentSummary(patient.id);

    res.json({
      success: true,
      data: {
        medicalRecords,
        treatmentSummary,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch medical records',
    });
  }
}

/**
 * GET /api/patient/medical-records/export
 */
export async function exportMedicalRecords(req, res) {
  try {
    const patientUserId = req.user.userId;
    const patient = await getOrCreatePatient(patientUserId);

    const { getMedicalRecordsByPatientId, getPatientTreatmentSummary } = await import(
      '../models/medicalRecordModel.js'
    );

    const medicalRecords = await getMedicalRecordsByPatientId(patient.id, {
      sortBy: 'createdAt',
      sortOrder: -1,
    });
    const treatmentSummary = await getPatientTreatmentSummary(patient.id);

    const db = getDB();
    const user = await db
      .collection('users')
      .findOne({ id: patientUserId }, { projection: { password: 0 } });

    res.json({
      success: true,
      data: {
        patient: {
          name: user?.name || patient.name,
          email: user?.email || patient.email,
          mobile: user?.mobile || patient.mobile,
          age: patient.age,
          gender: patient.gender,
          bloodType: patient.bloodType,
        },
        exportDate: new Date().toISOString(),
        totalRecords: medicalRecords.length,
        treatmentSummary,
        medicalRecords,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to export medical records',
    });
  }
}
