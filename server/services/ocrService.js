/**
 * OCR Service
 * Preserves raw OCR text, line structure, numeric digits (no 0->O blind substitution),
 * and distinguishes medicine names from dosage/frequency instructions.
 */

import { createWorker } from 'tesseract.js';

const HEADER_PATTERNS = [
  /^(dr\.?|doctor|clinic|hospital|medical\s+center|rx|patient|name|age|sex|gender|date|address|phone|mobile|email|reg\.?\s*no|signature|sign)\b/i,
  /^\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}$/,
  /^(diagnosis|symptoms|advice|follow\s*up|notes)\s*:/i,
];

const INSTRUCTION_ONLY_PATTERNS = [
  /^(take|use|apply|drink|swallow|chew|inhale|before|after|with|without|daily|twice|thrice|once|every|morning|evening|night|bedtime|meals?|food|water|repeat|sos|prn|od|bd|tds|qid|hs)\b/i,
  /^(tablet|tablets|tab|capsule|capsules|cap|syrup|injection|inj|cream|ointment|drops|gel|powder|suspension|inhaler)s?$/i,
];

const STRENGTH_REGEX = /\b(\d+(?:\.\d+)?\s*(?:mg|mcg|ug|g|gm|ml|l|iu|%|w\/v|w\/w))\b/i;
const FORM_REGEX = /\b(tab(?:let)?s?|cap(?:sule)?s?|syrup|syp|inj(?:ection)?|cream|ointment|drops|gel|inhaler|suspension|powder)\b/i;
const FREQUENCY_REGEX = /\b(once\s+daily|twice\s+daily|thrice\s+daily|every\s+\d+\s*(?:hours?|hrs?)|[01]-[01]-[01]|od|bd|bid|tds|tid|qid|qds|hs|sos|prn|at\s+night|before\s+food|after\s+food|with\s+food)\b/i;
const DURATION_REGEX = /\b(\d+\s*(?:days?|weeks?|months?|d|w))\b/i;

/**
 * Extract raw text from an image buffer or data URI without mutating numeric digits.
 */
export async function extractTextFromImage(imageSource) {
  let worker = null;
  try {
    worker = await createWorker('eng');
    const ret = await worker.recognize(imageSource);
    const rawText = String(ret?.data?.text || '').replace(/\r\n/g, '\n').trim();
    const confidence = typeof ret?.data?.confidence === 'number' ? ret.data.confidence : null;
    await worker.terminate();
    return { rawText, confidence };
  } catch (error) {
    if (worker) {
      await worker.terminate().catch(() => {});
    }
    const err = new Error(`OCR extraction failed: ${error.message}`);
    err.statusCode = 502;
    throw err;
  }
}

/**
 * Parse structured medicine candidates from OCR raw text while preserving line structure,
 * strength, units, dosage form, frequency, and duration.
 */
export function parseStructuredMedicinesFromText(rawText) {
  if (!rawText || typeof rawText !== 'string') return [];

  const lines = rawText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length >= 3);

  const items = [];
  const seenNames = new Set();

  for (const line of lines) {
    if (HEADER_PATTERNS.some((p) => p.test(line))) continue;
    if (/^\d+$/.test(line)) continue;
    if (/^[^\w]+$/.test(line)) continue;
    if (INSTRUCTION_ONLY_PATTERNS.some((p) => p.test(line)) && !STRENGTH_REGEX.test(line)) continue;

    // Strip leading numbering like "1." or "Rx)"
    let working = line.replace(/^(?:\d+[.)]\s*|[-*•]\s*|rx\s*[:.)-]?\s*)/i, '').trim();
    if (working.length < 3) continue;

    const strengthMatch = working.match(STRENGTH_REGEX);
    const formMatch = working.match(FORM_REGEX);
    const frequencyMatch = working.match(FREQUENCY_REGEX);
    const durationMatch = working.match(DURATION_REGEX);

    const strength = strengthMatch ? strengthMatch[1].replace(/\s+/g, '') : null;
    const dosageForm = formMatch ? formMatch[1] : null;
    const frequency = frequencyMatch ? frequencyMatch[1] : null;
    const duration = durationMatch ? durationMatch[1] : null;

    // Extract medicine name by removing trailing dosage/frequency/duration tokens carefully
    let medicineName = working;
    if (frequencyMatch && frequencyMatch.index !== undefined) {
      medicineName = medicineName.slice(0, frequencyMatch.index).trim();
    }
    if (durationMatch && durationMatch.index !== undefined && durationMatch.index < medicineName.length) {
      medicineName = medicineName.slice(0, durationMatch.index).trim();
    }
    // Remove leading dosage form prefix like "Tab. Paracetamol 500mg"
    medicineName = medicineName.replace(/^(?:tab(?:let)?|cap(?:sule)?|syp|syrup|inj)\.?\s+/i, '').trim();
    // Clean trailing punctuation
    medicineName = medicineName.replace(/[,;:\-]+$/, '').trim();

    const letterCount = (medicineName.match(/[a-zA-Z]/g) || []).length;
    if (letterCount < 3 || medicineName.length > 80) continue;

    const dedupKey = `${medicineName.toLowerCase()}|${(strength || '').toLowerCase()}`;
    if (seenNames.has(dedupKey)) continue;
    seenNames.add(dedupKey);

    items.push({
      rawLine: line,
      name: medicineName,
      strength,
      dosageForm,
      frequency,
      duration,
      instructions: [frequency, duration].filter(Boolean).join(', ') || null,
    });
  }

  return items.slice(0, 20);
}

/**
 * Backward-compatible helper returning array of parsed medicine name strings (with strength if present).
 */
export function parseMedicinesFromText(rawText) {
  return parseStructuredMedicinesFromText(rawText).map((item) => item.name);
}
