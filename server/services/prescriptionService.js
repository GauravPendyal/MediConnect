/**
 * Prescription & Upload Security Service
 * Enforces strict server-side prescription validation, careful medicine matching,
 * magic-byte file inspection, and safe private file storage.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getDB } from '../config/mongodb.js';
import { ENV } from '../config/env.js';

const MAGIC_BYTES = {
  jpeg: (buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff,
  png: (buf) =>
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a,
  gif: (buf) =>
    buf.length >= 6 &&
    (buf.subarray(0, 6).toString('ascii') === 'GIF87a' ||
      buf.subarray(0, 6).toString('ascii') === 'GIF89a'),
  webp: (buf) =>
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP',
};

const MIME_TO_TYPE = {
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

/**
 * Validate image buffer by magic bytes (actual file content, not just filename/MIME header).
 */
export function detectImageTypeFromBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  for (const [type, checker] of Object.entries(MAGIC_BYTES)) {
    if (checker(buffer)) return type;
  }
  return null;
}

export function validateImageUpload({ buffer, declaredMime, maxBytes = 5 * 1024 * 1024 }) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { valid: false, error: 'Empty or missing file buffer' };
  }
  if (buffer.length > maxBytes) {
    return { valid: false, error: `File size exceeds ${(maxBytes / (1024 * 1024)).toFixed(0)}MB limit` };
  }

  const detectedType = detectImageTypeFromBuffer(buffer);
  if (!detectedType) {
    return { valid: false, error: 'File content is not a valid supported image (JPEG, PNG, GIF, WEBP)' };
  }

  if (declaredMime) {
    const normalizedDeclared = MIME_TO_TYPE[declaredMime.toLowerCase()];
    if (!normalizedDeclared || normalizedDeclared !== detectedType) {
      return { valid: false, error: 'Declared file MIME type does not match actual image content' };
    }
  }

  return { valid: true, detectedType, ext: detectedType === 'jpeg' ? '.jpg' : `.${detectedType}` };
}

/**
 * Decode and validate a base64 data URI image safely.
 */
export function parseAndValidateBase64Image(dataUri, maxBytes = 5 * 1024 * 1024) {
  if (!dataUri || typeof dataUri !== 'string') {
    return { valid: false, error: 'Image data is required' };
  }
  const match = dataUri.match(/^data:(image\/(?:jpeg|jpg|png|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    return { valid: false, error: 'Invalid image format. Only JPEG, PNG, GIF, and WEBP base64 images are allowed.' };
  }
  const declaredMime = match[1].toLowerCase();
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');

  const check = validateImageUpload({ buffer, declaredMime, maxBytes });
  if (!check.valid) return check;

  return {
    valid: true,
    buffer,
    mimeType: declaredMime,
    detectedType: check.detectedType,
    ext: check.ext,
  };
}

/**
 * Save prescription image safely outside public static roots with a UUID filename.
 */
export function savePrivatePrescriptionImage(buffer, ext) {
  const uploadsRoot = ENV.getConfig().uploadsDir;
  const rxDir = path.resolve(uploadsRoot, 'prescriptions');
  fs.mkdirSync(rxDir, { recursive: true });

  const safeFilename = `${crypto.randomUUID()}${ext}`;
  const fullPath = path.resolve(rxDir, safeFilename);
  if (!fullPath.startsWith(rxDir + path.sep)) {
    throw new Error('Unsafe storage path detected');
  }

  fs.writeFileSync(fullPath, buffer, { mode: 0o600 });
  return {
    storageFilename: safeFilename,
    relativePath: path.join('prescriptions', safeFilename),
  };
}

/**
 * Resolve a private stored upload safely against path traversal.
 */
export function resolveSafePrivateUpload(relativePath) {
  if (!relativePath || typeof relativePath !== 'string') return null;
  const uploadsRoot = path.resolve(ENV.getConfig().uploadsDir);
  const normalized = path.normalize(relativePath).replace(/^(\.\.(\/|\\|$))+/, '');
  const resolved = path.resolve(uploadsRoot, normalized);
  if (!resolved.startsWith(uploadsRoot + path.sep)) {
    return null;
  }
  if (!fs.existsSync(resolved)) {
    return null;
  }
  return resolved;
}

/**
 * Normalize a medicine name for accurate token/strength comparison (no loose substring matching).
 */
export function normalizeMedicineName(name) {
  if (!name || typeof name !== 'string') return { baseName: '', strength: null, tokens: [] };

  const cleaned = name
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/(?<!\d)\.(?!\d)/g, ' ')
    .replace(/[^a-z0-9.%+\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const strengthMatch = cleaned.match(/\b(\d+(?:\.\d+)?\s*(?:mg|mcg|ug|g|gm|ml|iu|%))\b/i);
  const strength = strengthMatch ? strengthMatch[1].replace(/\s+/g, '') : null;

  const stopWords = new Set(['tablet', 'tablets', 'tab', 'capsule', 'capsules', 'cap', 'syrup', 'cream', 'gel', 'inhaler', 'drops', 'injection']);
  const tokens = cleaned
    .replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|ug|g|gm|ml|iu|%)\b/g, '')
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !stopWords.has(t));

  return {
    baseName: tokens.join(' '),
    strength,
    tokens,
  };
}

/**
 * Carefully determine whether a prescribed medicine entry authorizes a catalog medicine.
 * Rejects loose partial-word matches (e.g. "cin" will NOT match "Azithromycin").
 */
export function doesPrescribedMedicineMatch(prescribedMedName, catalogMedicineName) {
  const rx = normalizeMedicineName(prescribedMedName);
  const cat = normalizeMedicineName(catalogMedicineName);

  if (!rx.baseName || !cat.baseName) return false;

  // Exact normalized base name match
  const baseMatches =
    rx.baseName === cat.baseName ||
    // Or all primary active-ingredient tokens of prescription appear as exact whole words in catalog name
    (rx.tokens.length > 0 &&
      rx.tokens.every((token) => cat.tokens.includes(token)));

  if (!baseMatches) return false;

  // If BOTH specify a strength (e.g. 500mg vs 250mg), strengths must match
  if (rx.strength && cat.strength && rx.strength !== cat.strength) {
    return false;
  }

  return true;
}

/**
 * Validate whether a patient is authorized to purchase a list of prescription-required medicines.
 * Fails CLOSED on missing, expired, unverified, or mismatched prescriptions.
 */
export async function validatePatientPrescriptionsForItems({
  userId,
  patientId,
  requiredMedicines,
  explicitPrescriptionId = null,
}) {
  if (!requiredMedicines || requiredMedicines.length === 0) {
    return { valid: true, verifiedPrescriptionIds: [] };
  }

  const db = getDB();
  const nowIso = new Date().toISOString();

  // Build strict ownership filter for this patient only
  const ownerFilter = {
    $or: [{ patientId }, { userId }],
  };

  if (explicitPrescriptionId) {
    const rx = await db.collection('prescriptions').findOne({
      id: explicitPrescriptionId,
      ...ownerFilter,
    });

    if (!rx) {
      return {
        valid: false,
        statusCode: 403,
        message: 'Prescription not found or does not belong to you.',
      };
    }

    if (rx.status !== 'verified' && rx.status !== 'active') {
      return {
        valid: false,
        statusCode: 403,
        message: `Prescription is not verified (current status: ${rx.status}). Uncertain OCR scans require doctor or pharmacist verification before purchasing prescription medicines.`,
      };
    }

    if (rx.expiresAt && rx.expiresAt <= nowIso) {
      return {
        valid: false,
        statusCode: 403,
        message: 'The selected prescription has expired.',
      };
    }
  }

  // Fetch all valid, non-expired, verified prescriptions belonging ONLY to this patient
  const validPrescriptions = await db
    .collection('prescriptions')
    .find({
      $and: [
        ownerFilter,
        { status: { $in: ['verified', 'active'] } },
        {
          $or: [
            { expiresAt: { $gt: nowIso } },
            { expiresAt: { $exists: false } },
            { expiresAt: null },
          ],
        },
      ],
    })
    .sort({ createdAt: -1 })
    .limit(50)
    .toArray();

  // Also check doctor-created medicalRecords (created within last 6 months)
  const sixMonthsAgoIso = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString();
  const doctorRecords = await db
    .collection('medicalRecords')
    .find({
      patientId,
      createdAt: { $gte: sixMonthsAgoIso },
    })
    .sort({ createdAt: -1 })
    .limit(50)
    .toArray();

  // If explicitPrescriptionId was supplied, check against that prescription first
  const candidatePrescriptions = explicitPrescriptionId
    ? validPrescriptions.filter((p) => p.id === explicitPrescriptionId)
    : validPrescriptions;

  const missingMedicines = [];
  const matchedPrescriptionIds = new Set();

  for (const med of requiredMedicines) {
    let matched = false;

    for (const rx of candidatePrescriptions) {
      // Check createdAt fallback expiry (6 months) if expiresAt was omitted
      if (!rx.expiresAt && rx.createdAt && rx.createdAt < sixMonthsAgoIso) {
        continue;
      }
      const rxMeds = Array.isArray(rx.verifiedMedicines) && rx.verifiedMedicines.length > 0
        ? rx.verifiedMedicines
        : rx.medicines || [];

      if (rxMeds.some((pm) => doesPrescribedMedicineMatch(pm.name || pm, med.name))) {
        matched = true;
        matchedPrescriptionIds.add(rx.id || rx._id);
        break;
      }
    }

    if (!matched && !explicitPrescriptionId) {
      for (const rec of doctorRecords) {
        const recMeds = rec.prescribedMedicines || [];
        if (recMeds.some((pm) => doesPrescribedMedicineMatch(pm.name || pm, med.name))) {
          matched = true;
          matchedPrescriptionIds.add(rec.id);
          break;
        }
      }
    }

    if (!matched) {
      missingMedicines.push(med.name);
    }
  }

  if (missingMedicines.length > 0) {
    return {
      valid: false,
      statusCode: 403,
      message: `Valid verified prescription required for: ${missingMedicines.join(', ')}.`,
      missingMedicines,
    };
  }

  return {
    valid: true,
    verifiedPrescriptionIds: Array.from(matchedPrescriptionIds),
  };
}
