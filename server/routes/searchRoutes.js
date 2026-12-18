/**
 * Search & Prescription Upload Routes
 */

import express from 'express';
import {
  uploadPrescription,
  getPrescriptionStatus,
  getPrescriptionImage,
  verifyUploadedPrescription,
  globalSearch,
} from '../controllers/searchController.js';
import { authenticateToken, requireRole } from '../middleware/authMiddleware.js';
import { validateBody, validateParamId } from '../middleware/validate.js';
import { verifyPrescriptionSchema } from '../validation/schemas.js';

const router = express.Router();

router.use(authenticateToken);

router.post('/upload-prescription', requireRole('patient'), uploadPrescription);
router.get('/prescription/:id', validateParamId('id'), getPrescriptionStatus);
router.get('/prescription/:id/image', validateParamId('id'), getPrescriptionImage);
router.post(
  '/prescription/:id/verify',
  requireRole('doctor', 'admin'),
  validateParamId('id'),
  validateBody(verifyPrescriptionSchema),
  verifyUploadedPrescription
);
router.get('/global', globalSearch);

export default router;
