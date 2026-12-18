/**
 * Prescription Model
 * Stores doctor-issued and OCR-uploaded prescriptions with status, expiry, and ownership.
 */

import crypto from 'crypto';
import { getDB } from '../config/mongodb.js';

export function getPrescriptionsCollection() {
  return getDB().collection('prescriptions');
}

function normalizeMedicineEntry(med) {
  return {
    name: String(med.name || '').trim(),
    dosage: med.dosage || '',
    duration: med.duration || '',
    instructions: med.instructions || '',
    timing: {
      morning: Boolean(med.timing?.morning),
      afternoon: Boolean(med.timing?.afternoon),
      night: Boolean(med.timing?.night),
    },
    frequency: med.frequency || '',
  };
}

/**
 * Create a new prescription.
 * Doctor-issued prescriptions default to status 'verified' with a 6-month expiry.
 */
export async function createPrescription(prescriptionData) {
  const collection = getPrescriptionsCollection();
  const id = prescriptionData.id || `pres_${crypto.randomUUID()}`;
  const medicines = (prescriptionData.medicines || []).map(normalizeMedicineEntry);
  const now = new Date();
  const defaultExpiry = new Date(now);
  defaultExpiry.setMonth(defaultExpiry.getMonth() + 6);

  const prescription = {
    _id: id,
    id,
    appointmentId: prescriptionData.appointmentId || null,
    doctorId: prescriptionData.doctorId || null,
    doctorName: prescriptionData.doctorName || null,
    patientId: prescriptionData.patientId,
    userId: prescriptionData.userId || null,
    patientName: prescriptionData.patientName || null,
    patientEmail: prescriptionData.patientEmail || null,
    medicines,
    medications: medicines, // Alias for frontend compatibility
    diagnosis: prescriptionData.diagnosis || '',
    notes: prescriptionData.notes || null,
    source: prescriptionData.source || 'doctor', // 'doctor' | 'ocr_upload'
    status: prescriptionData.status || 'verified', // 'verified' | 'pending_verification' | 'processing' | 'rejected' | 'failed' | 'expired'
    expiresAt: prescriptionData.expiresAt || defaultExpiry.toISOString(),
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };

  await collection.insertOne(prescription);
  return prescription;
}

export async function updatePrescription(prescriptionId, updateData, ownerDoctorId = null) {
  const collection = getPrescriptionsCollection();
  const sanitized = { ...updateData };
  delete sanitized._id;
  delete sanitized.id;
  delete sanitized.doctorId;
  delete sanitized.patientId;

  if (sanitized.medicines || sanitized.medications) {
    const rawList = sanitized.medicines || sanitized.medications;
    const normalized = rawList.map(normalizeMedicineEntry);
    sanitized.medicines = normalized;
    sanitized.medications = normalized;
  }

  const query = { $or: [{ id: prescriptionId }, { _id: prescriptionId }] };
  if (ownerDoctorId) {
    query.doctorId = ownerDoctorId;
  }

  return await collection.findOneAndUpdate(
    query,
    {
      $set: {
        ...sanitized,
        updatedAt: new Date().toISOString(),
      },
    },
    { returnDocument: 'after' }
  );
}

export async function deletePrescription(prescriptionId, ownerDoctorId = null) {
  const collection = getPrescriptionsCollection();
  const query = { $or: [{ id: prescriptionId }, { _id: prescriptionId }] };
  if (ownerDoctorId) {
    query.doctorId = ownerDoctorId;
  }
  const result = await collection.deleteOne(query);
  return result.deletedCount > 0;
}

export async function getPrescriptionById(prescriptionId) {
  if (!prescriptionId) return null;
  return await getPrescriptionsCollection().findOne({
    $or: [{ id: prescriptionId }, { _id: prescriptionId }],
  });
}

export async function getPrescriptionsByDoctorId(doctorId, filters = {}) {
  return await getPrescriptionsCollection()
    .find({ doctorId, ...filters })
    .sort({ createdAt: -1 })
    .toArray();
}

export async function getPrescriptionsByPatientId(patientId) {
  return await getPrescriptionsCollection()
    .find({ $or: [{ patientId }, { userId: patientId }] })
    .sort({ createdAt: -1 })
    .toArray();
}

export async function getPrescriptionsByAppointmentId(appointmentId) {
  return await getPrescriptionsCollection()
    .find({ appointmentId })
    .sort({ createdAt: -1 })
    .toArray();
}
