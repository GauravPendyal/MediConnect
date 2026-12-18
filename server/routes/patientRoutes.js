/**
 * Patient Routes
 */

import express from 'express';
import {
  getAllDoctors,
  bookAppointment,
  getPatientAppointments,
  getPatientNotifications,
  markPatientNotificationAsRead,
  markAllPatientNotificationsAsRead,
  updatePatientProfile,
  changePassword,
  cancelPatientAppointment,
  reschedulePatientAppointment,
  getPatientMedicalRecords,
  getPatientProfile,
  exportMedicalRecords,
} from '../controllers/patientController.js';
import { getAvailableSlots } from '../controllers/doctorController.js';
import { authenticateToken, requireRole } from '../middleware/authMiddleware.js';
import { validateBody, validateParamId } from '../middleware/validate.js';
import {
  bookAppointmentSchema,
  rescheduleAppointmentSchema,
  cancelAppointmentSchema,
  changePasswordSchema,
} from '../validation/schemas.js';

const router = express.Router();

// Public route for browsing active doctors
router.get('/doctors/public', getAllDoctors);

// All remaining routes require authentication
router.use(authenticateToken);

// Doctor browsing & slots
router.get('/doctors', getAllDoctors);
router.get('/doctors/:id/slots', validateParamId('id'), getAvailableSlots);

// Appointments (verified payment + atomic slot locking)
router.get('/appointments', requireRole('patient'), getPatientAppointments);
router.post('/appointments', requireRole('patient'), validateBody(bookAppointmentSchema), bookAppointment);
router.put(
  '/appointments/:id/cancel',
  requireRole('patient'),
  validateParamId('id'),
  validateBody(cancelAppointmentSchema),
  cancelPatientAppointment
);
router.put(
  '/appointments/:id/reschedule',
  requireRole('patient'),
  validateParamId('id'),
  validateBody(rescheduleAppointmentSchema),
  reschedulePatientAppointment
);

// Medical Records
router.get('/medical-records', requireRole('patient'), getPatientMedicalRecords);
router.get('/medical-records/export', requireRole('patient'), exportMedicalRecords);

// Notifications (ownership enforced in controller & model)
router.get('/notifications', requireRole('patient'), getPatientNotifications);
router.put('/notifications/read-all', requireRole('patient'), markAllPatientNotificationsAsRead);
router.put('/notifications/:id/read', requireRole('patient'), validateParamId('id'), markPatientNotificationAsRead);

// Profile
router.get('/profile', requireRole('patient'), getPatientProfile);
router.put('/profile', requireRole('patient'), updatePatientProfile);
router.put('/password', requireRole('patient'), validateBody(changePasswordSchema), changePassword);

export default router;
