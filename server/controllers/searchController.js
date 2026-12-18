/**
 * Search & Prescription OCR Controller
 * Securely handles OCR prescription uploads, private image access, verification, and global search.
 */

import crypto from 'crypto';
import { searchDocuments, getESClient } from '../services/searchService.js';
import {
  extractTextFromImage,
  parseStructuredMedicinesFromText,
} from '../services/ocrService.js';
import {
  parseAndValidateBase64Image,
  savePrivatePrescriptionImage,
  resolveSafePrivateUpload,
  doesPrescribedMedicineMatch,
} from '../services/prescriptionService.js';
import { searchMedicinesInDB } from '../models/medicineModel.js';
import { getRecommendationsFromPrescription } from '../services/recommendationService.js';
import { getOrCreatePatient } from '../models/patientModel.js';
import { getChannel } from '../config/rabbitmq.js';
import { getDB } from '../config/mongodb.js';
import { escapeRegex } from '../middleware/validate.js';

/**
 * Match structured OCR medicine names carefully against the medicine catalog.
 */
export async function matchExtractedMedicinesToCatalog(structuredMedicines) {
  const db = getDB();
  const allMeds = await db
    .collection('medicines')
    .find(
      {},
      { projection: { id: 1, name: 1, price: 1, image: 1, category: 1, stock: 1, description: 1, requiresPrescription: 1 } }
    )
    .toArray();

  const matches = [];
  for (const extracted of structuredMedicines) {
    const matched = [];
    for (const catalogMed of allMeds) {
      if (doesPrescribedMedicineMatch(extracted.rawLine || extracted.name, catalogMed.name)) {
        matched.push({
          id: catalogMed.id || catalogMed._id?.toString(),
          name: catalogMed.name,
          price: catalogMed.price,
          image: catalogMed.image || null,
          category: catalogMed.category,
          stock: catalogMed.stock,
          description: catalogMed.description,
          requiresPrescription: Boolean(catalogMed.requiresPrescription),
        });
      }
    }

    if (matched.length > 0) {
      matches.push({
        extractedName: extracted.name,
        rawLine: extracted.rawLine,
        strength: extracted.strength,
        dosageForm: extracted.dosageForm,
        frequency: extracted.frequency,
        duration: extracted.duration,
        matchedMedicines: matched.slice(0, 3),
      });
    }
  }

  return matches;
}

/**
 * POST /api/search/upload-prescription
 */
export async function uploadPrescription(req, res) {
  try {
    const userId = req.user.userId;
    const { image } = req.body || {};

    if (!image) {
      return res.status(400).json({
        success: false,
        message: 'Prescription image is required',
      });
    }

    // Validate base64 header AND actual magic bytes + size limit (5MB)
    const imageCheck = parseAndValidateBase64Image(image, 5 * 1024 * 1024);
    if (!imageCheck.valid) {
      return res.status(400).json({
        success: false,
        message: imageCheck.error,
      });
    }

    const patient = await getOrCreatePatient(userId);
    const savedFile = savePrivatePrescriptionImage(imageCheck.buffer, imageCheck.ext);
    const prescriptionId = `rx_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const db = getDB();
    await db.collection('prescriptions').insertOne({
      _id: prescriptionId,
      id: prescriptionId,
      userId,
      patientId: patient.id,
      source: 'ocr_upload',
      storagePath: savedFile.relativePath,
      storageFilename: savedFile.storageFilename,
      mimeType: imageCheck.mimeType,
      status: 'processing',
      requiresHumanVerification: true,
      ocrAttemptCount: 1,
      rawText: null,
      extractedText: null,
      extractedMedicines: [],
      structuredMedicines: [],
      suggestions: [],
      createdAt: now,
      updatedAt: now,
    });

    try {
      const { rawText, confidence } = await extractTextFromImage(imageCheck.buffer);
      const structuredMedicines = parseStructuredMedicinesFromText(rawText);
      const extractedMedicines = structuredMedicines.map((m) => m.name);
      const matches = await matchExtractedMedicinesToCatalog(structuredMedicines);

      let recommendations = null;
      try {
        recommendations = await getRecommendationsFromPrescription(rawText, 5);
      } catch (recError) {
        console.warn('Recommendation service error:', recError.message);
      }

      // Uncertain OCR output MUST NOT be treated as verified automatically
      const nextStatus = 'pending_verification';
      const processedAt = new Date().toISOString();

      await db.collection('prescriptions').updateOne(
        { id: prescriptionId },
        {
          $set: {
            status: nextStatus,
            requiresHumanVerification: true,
            ocrConfidence: confidence,
            rawText,
            extractedText: rawText,
            extractedMedicines,
            structuredMedicines,
            suggestions: matches,
            processedAt,
            updatedAt: processedAt,
          },
        }
      );

      try {
        const { createNotification } = await import('../models/notificationModel.js');
        await createNotification({
          userId,
          userRole: 'patient',
          type: 'prescription',
          title: 'Prescription Scanned — Pending Verification',
          message: `OCR extracted ${structuredMedicines.length} item(s). Please review the text; prescription-only medicines require clinical verification before purchase.`,
          relatedId: prescriptionId,
        });
      } catch (notifErr) {
        console.warn('⚠️ Non-blocking notification error:', notifErr.message);
      }

      res.json({
        success: true,
        message: 'Prescription scanned. Please verify extracted details.',
        data: {
          id: prescriptionId,
          status: nextStatus,
          requiresHumanVerification: true,
          ocrConfidence: confidence,
          rawText,
          extractedText: rawText,
          extractedMedicines,
          structuredMedicines,
          matches,
          recommendations: recommendations || null,
        },
      });
    } catch (ocrError) {
      console.error('OCR processing error:', ocrError.message);
      const failedAt = new Date().toISOString();

      await db.collection('prescriptions').updateOne(
        { id: prescriptionId },
        {
          $set: {
            status: 'failed',
            error: 'OCR extraction failed',
            updatedAt: failedAt,
          },
        }
      );

      const channel = getChannel();
      if (channel) {
        channel.sendToQueue(
          'ocr_queue',
          Buffer.from(
            JSON.stringify({
              eventId: `ocr_${prescriptionId}`,
              prescriptionId,
              userId,
              storagePath: savedFile.relativePath,
            })
          ),
          { persistent: true }
        );
      }

      res.status(202).json({
        success: true,
        message: 'Prescription uploaded. OCR processing failed synchronously and has been queued for retry.',
        data: {
          id: prescriptionId,
          status: 'failed',
          requiresHumanVerification: true,
        },
      });
    }
  } catch (error) {
    console.error('Prescription upload error:', error.message);
    res.status(500).json({
      success: false,
      message: 'Failed to upload prescription',
    });
  }
}

/**
 * GET /api/search/prescription/:id
 * Fetch OCR prescription status & extracted results (owner, doctor, or admin only).
 */
export async function getPrescriptionStatus(req, res) {
  try {
    const { id } = req.params;
    const db = getDB();
    const rx = await db.collection('prescriptions').findOne({ id });

    if (!rx) {
      return res.status(404).json({ success: false, message: 'Prescription not found' });
    }

    const isOwner = rx.userId === req.user.userId;
    const isPrivileged = req.user.role === 'admin' || req.user.role === 'doctor';
    if (!isOwner && !isPrivileged) {
      return res.status(403).json({ success: false, message: 'Access denied' });
    }

    const { storagePath, storageFilename, ...safeRx } = rx;
    res.json({ success: true, data: safeRx });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch prescription' });
  }
}

/**
 * GET /api/search/prescription/:id/image
 * Stream private prescription image only to its owner, an active doctor, or an admin.
 */
export async function getPrescriptionImage(req, res) {
  try {
    const { id } = req.params;
    const db = getDB();
    const rx = await db.collection('prescriptions').findOne({ id });

    if (!rx || !rx.storagePath) {
      return res.status(404).json({ success: false, message: 'Prescription image not found' });
    }

    const isOwner = rx.userId === req.user.userId;
    const isPrivileged = req.user.role === 'admin' || req.user.role === 'doctor';
    if (!isOwner && !isPrivileged) {
      return res.status(403).json({ success: false, message: 'Access denied' });
    }

    const resolvedPath = resolveSafePrivateUpload(rx.storagePath);
    if (!resolvedPath) {
      return res.status(404).json({ success: false, message: 'Prescription image file not found' });
    }

    res.setHeader('Content-Type', rx.mimeType || 'image/jpeg');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(resolvedPath);
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to retrieve prescription image' });
  }
}

/**
 * POST /api/search/prescription/:id/verify
 * Verify or reject an OCR-uploaded prescription (Doctor or Admin only).
 */
export async function verifyUploadedPrescription(req, res) {
  try {
    const { id } = req.params;
    const { verifiedMedicines, notes, approved = true, expiresAt } = req.body;
    const db = getDB();

    const rx = await db.collection('prescriptions').findOne({ id });
    if (!rx) {
      return res.status(404).json({ success: false, message: 'Prescription not found' });
    }

    const defaultExpiry = new Date();
    defaultExpiry.setMonth(defaultExpiry.getMonth() + 3);

    const nextStatus = approved ? 'verified' : 'rejected';
    const updated = await db.collection('prescriptions').findOneAndUpdate(
      { id },
      {
        $set: {
          status: nextStatus,
          requiresHumanVerification: false,
          verifiedBy: req.user.userId,
          verifiedByRole: req.user.role,
          verifiedAt: new Date().toISOString(),
          verifiedMedicines: verifiedMedicines || rx.structuredMedicines || [],
          verificationNotes: notes || null,
          expiresAt: expiresAt || rx.expiresAt || defaultExpiry.toISOString(),
          updatedAt: new Date().toISOString(),
        },
      },
      { returnDocument: 'after' }
    );

    const { storagePath, storageFilename, ...safeRx } = updated;
    res.json({
      success: true,
      message: `Prescription ${nextStatus}`,
      data: safeRx,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to verify prescription' });
  }
}

/**
 * GET /api/search/global
 */
export async function globalSearch(req, res) {
  try {
    const { q, category, type } = req.query;

    if (!q || typeof q !== 'string' || !q.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Query parameter q is required',
      });
    }

    const cleanQuery = q.trim().slice(0, 100);
    let medicines = [];
    let doctors = [];

    const esClient = getESClient();
    if (esClient) {
      try {
        const medicineResults = await searchDocuments('medicines', cleanQuery, [
          'name',
          'description',
          'category',
        ]);
        if (medicineResults) {
          medicines = medicineResults
            .filter((m) => !category || m.category === category)
            .map((m) => ({
              id: m.id || m._id,
              name: m.name,
              category: m.category,
              price: m.price,
              image: m.image,
              stock: m.stock,
            }));
        }

        const doctorResults = await searchDocuments('doctors', cleanQuery, [
          'name',
          'specialization',
          'about',
        ]);
        if (doctorResults) {
          doctors = doctorResults.map((d) => ({
            id: d.id || d._id,
            name: d.name,
            specialization: d.specialization,
            rating: d.rating,
            consultationPrice: d.consultationPrice,
            image: d.image,
          }));
        }
      } catch (esError) {
        console.warn('ElasticSearch search failed, falling back to DB:', esError.message);
      }
    }

    if (medicines.length === 0) {
      medicines = await searchMedicinesInDB(cleanQuery);
      if (category) {
        medicines = medicines.filter((m) => m.category === category);
      }
    }

    if (doctors.length === 0) {
      const db = getDB();
      const regex = new RegExp(escapeRegex(cleanQuery), 'i');
      const doctorDocs = await db
        .collection('users')
        .find(
          {
            role: 'doctor',
            status: 'active',
            $or: [{ name: regex }, { specialization: regex }],
          },
          { projection: { password: 0, email: 0, mobile: 0, resetPasswordTokenHash: 0 } }
        )
        .limit(50)
        .toArray();

      doctors = doctorDocs.map((d) => ({
        id: d.id,
        name: d.name,
        specialization: d.specialization,
        rating: d.rating || 4.5,
        consultationPrice: d.consultationPrice || 500,
        image: d.image,
      }));
    }

    const result = {};
    if (!type || type === 'medicine') result.medicines = medicines;
    if (!type || type === 'doctor') result.doctors = doctors;

    res.json({
      success: true,
      data: result,
      source: esClient ? 'elasticsearch' : 'database',
    });
  } catch (error) {
    console.error('Global search error:', error.message);
    res.status(500).json({
      success: false,
      message: 'Search failed',
    });
  }
}
