/**
 * Upload Routes
 * Validates MIME + actual magic bytes, re-encodes via sharp, stores outside public static folders.
 */

import express from 'express';
import multer from 'multer';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { authenticateToken } from '../middleware/authMiddleware.js';
import { validateImageUpload, resolveSafePrivateUpload } from '../services/prescriptionService.js';
import { ENV } from '../config/env.js';

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

/**
 * POST /api/upload/profile
 */
router.post('/profile', authenticateToken, upload.single('image'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded' });
    }

    const validation = validateImageUpload({
      buffer: req.file.buffer,
      declaredMime: req.file.mimetype,
      maxBytes: 5 * 1024 * 1024,
    });

    if (!validation.valid) {
      return res.status(400).json({ success: false, message: validation.error });
    }

    const uploadsRoot = ENV.getConfig().uploadsDir;
    const profilesDir = path.resolve(uploadsRoot, 'profiles');
    fs.mkdirSync(profilesDir, { recursive: true });

    const safeFilename = `${req.user.userId}-${crypto.randomUUID()}.jpg`;
    const filepath = path.resolve(profilesDir, safeFilename);
    if (!filepath.startsWith(profilesDir + path.sep)) {
      return res.status(400).json({ success: false, message: 'Invalid upload path' });
    }

    await sharp(req.file.buffer)
      .resize(400, 400, { fit: 'cover', position: 'center' })
      .jpeg({ quality: 85 })
      .toFile(filepath);

    const imageUrl = `/api/upload/profile/${safeFilename}`;

    res.json({
      success: true,
      message: 'Image uploaded and processed successfully',
      data: {
        imageUrl,
        filename: safeFilename,
        size: req.file.size,
        processed: true,
      },
    });
  } catch (error) {
    console.error('Upload error:', error.message);
    res.status(500).json({ success: false, message: 'Upload failed. Please try again.' });
  }
});

/**
 * GET /api/upload/profile/:filename
 * Authenticated download of profile photo (prevents unauthenticated static directory browsing).
 */
router.get('/profile/:filename', authenticateToken, (req, res) => {
  const filename = path.basename(req.params.filename || '');
  if (!/^[a-zA-Z0-9_-]+\.jpg$/.test(filename)) {
    return res.status(400).json({ success: false, message: 'Invalid filename' });
  }
  const resolved = resolveSafePrivateUpload(path.join('profiles', filename));
  if (!resolved) {
    return res.status(404).json({ success: false, message: 'File not found' });
  }
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(resolved);
});

export default router;
