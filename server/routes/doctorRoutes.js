/**
 * Doctor Routes
 * All routes protected with JWT authentication and require active doctor status.
 */

import express from 'express';
import rateLimit from 'express-rate-limit';
import { authenticateToken, requireRole } from '../middleware/authMiddleware.js';
import { validateParamId } from '../middleware/validate.js';
import {
  getDashboardStats,
  getTodayAppointmentsHandler,
  addPatient,
  prescribeMedicine,
  createPrescriptionHandler,
  updateAppointmentStatusHandler,
  getNotifications,
  getDoctorPatients,
  getDoctorPrescriptions,
  getDoctorScheduleHandler,
  getDoctorEarningsReport,
  createPatientRecord,
  prescribeForAppointment,
  getDoctorAnalyticsHandler,
  exportDoctorReport,
} from '../controllers/doctorController.js';

const isTestEnv = process.env.NODE_ENV === 'test';

const analyticsRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTestEnv ? 1000 : 50,
  message: { success: false, message: 'Too many analytics requests. Please try again later.' },
});

const exportRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: isTestEnv ? 1000 : 10,
  message: { success: false, message: 'Too many export requests. Please try again later.' },
});

const router = express.Router();

router.use(authenticateToken);
router.use(requireRole('doctor'));

router.get('/dashboard-stats', getDashboardStats);
router.get('/today-appointments', getTodayAppointmentsHandler);
router.get('/earnings', getDoctorEarningsReport);
router.post('/add-patient', addPatient);
router.get('/patients', getDoctorPatients);
router.get('/prescriptions', getDoctorPrescriptions);

router.post('/prescribe/:appointmentId', validateParamId('appointmentId'), prescribeMedicine);
router.post('/create-prescription', createPrescriptionHandler);

// Ownership-enforced prescription update & delete
router.put('/prescriptions/:prescriptionId', validateParamId('prescriptionId'), async (req, res) => {
  try {
    const { updatePrescription } = await import('../models/prescriptionModel.js');
    const updated = await updatePrescription(req.params.prescriptionId, req.body, req.user.userId);
    if (!updated) {
      return res.status(404).json({
        success: false,
        message: 'Prescription not found or access denied',
      });
    }
    res.json({
      success: true,
      message: 'Prescription updated successfully',
      data: updated,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to update prescription',
    });
  }
});

router.delete('/prescriptions/:prescriptionId', validateParamId('prescriptionId'), async (req, res) => {
  try {
    const { deletePrescription } = await import('../models/prescriptionModel.js');
    const deleted = await deletePrescription(req.params.prescriptionId, req.user.userId);
    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: 'Prescription not found or access denied',
      });
    }
    res.json({
      success: true,
      message: 'Prescription deleted successfully',
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to delete prescription',
    });
  }
});

router.put('/update-appointment-status/:id', validateParamId('id'), updateAppointmentStatusHandler);
router.put('/appointments/:id/status', validateParamId('id'), updateAppointmentStatusHandler);
router.post('/patient-records', createPatientRecord);
router.put('/appointments/:id/prescribe', validateParamId('id'), prescribeForAppointment);

router.get('/analytics', analyticsRateLimit, getDoctorAnalyticsHandler);
router.get('/report', exportRateLimit, exportDoctorReport);

// Notifications — static route /read-all MUST precede /:id/read
router.get('/notifications', getNotifications);
router.put('/notifications/read-all', async (req, res) => {
  try {
    const { markAllNotificationsAsRead } = await import('../models/notificationModel.js');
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
});

router.put('/notifications/:id/read', validateParamId('id'), async (req, res) => {
  try {
    const { markNotificationAsRead } = await import('../models/notificationModel.js');
    const success = await markNotificationAsRead(req.params.id, req.user.userId, 'doctor');
    if (!success) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found',
      });
    }
    res.json({
      success: true,
      message: 'Notification marked as read',
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to mark notification as read',
    });
  }
});

router.get('/schedule', getDoctorScheduleHandler);

export default router;
