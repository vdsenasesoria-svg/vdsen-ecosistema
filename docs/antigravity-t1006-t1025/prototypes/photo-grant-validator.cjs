'use strict';
/**
 * VDSEN T1018 Alternative C — Scoped Grant & Binary Magic-Byte Photo Submission Validator (PROTOTYPE).
 * Isolated non-production module under docs/antigravity-t1006-t1025/prototypes/.
 * Zero writes to Firestore, Storage, or Auth.
 */
const crypto = require('node:crypto');

const MAX_FILES_PER_GRANT = 3;
const MAX_PHOTO_BYTES = 500 * 1024;
const REQUIRED_SCOPE = 'renewal_photos_upload';
const EXIF_STRIP_SPEC = 'canvas_reencode_strip_all_app_segments';

function toBuffer(input) {
  if (!input) return Buffer.alloc(0);
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input);
  return Buffer.from(String(input), 'utf8');
}

function inspectImageMagicBytes(bytes) {
  const buf = toBuffer(bytes);
  if (buf.length < 12) {
    return { valid: false, format: null, reason: 'EMPTY_OR_TRUNCATED' };
  }

  // Reject executable, markup, PDF, archive headers upfront
  const headAscii = buf.slice(0, Math.min(buf.length, 64)).toString('utf8').toLowerCase().trimStart();
  if (
    headAscii.startsWith('<html') ||
    headAscii.startsWith('<!doctype') ||
    headAscii.startsWith('<script') ||
    headAscii.startsWith('<svg') ||
    headAscii.startsWith('<?xml')
  ) {
    return { valid: false, format: null, reason: 'REJECTED_MARKUP_MASQUERADE' };
  }
  if (buf[0] === 0x4d && buf[1] === 0x5a) {
    return { valid: false, format: null, reason: 'REJECTED_EXECUTABLE_PE' };
  }
  if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) {
    return { valid: false, format: null, reason: 'REJECTED_EXECUTABLE_ELF' };
  }
  if (buf.slice(0, 4).toString('ascii') === '%PDF') {
    return { valid: false, format: null, reason: 'REJECTED_PDF' };
  }
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
    return { valid: false, format: null, reason: 'REJECTED_ZIP_ARCHIVE' };
  }

  // Reject embedded script tags (polyglot defense)
  const fullLower = buf.toString('latin1').toLowerCase();
  if (fullLower.includes('<script') || fullLower.includes('javascript:')) {
    return { valid: false, format: null, reason: 'REJECTED_POLYGLOT_SCRIPT' };
  }

  // Check real magic headers
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { valid: true, format: 'image/jpeg', reason: 'MAGIC_JPEG' };
  }
  if (
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return { valid: true, format: 'image/png', reason: 'MAGIC_PNG' };
  }
  if (
    buf.slice(0, 4).toString('ascii') === 'RIFF' &&
    buf.slice(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { valid: true, format: 'image/webp', reason: 'MAGIC_WEBP' };
  }

  return { valid: false, format: null, reason: 'UNSUPPORTED_MAGIC_BYTES' };
}

function computeSha256Hex(bytes) {
  return crypto.createHash('sha256').update(toBuffer(bytes)).digest('hex');
}

function validateGrantAccess({ grant, actorUid, nowMs = Date.now(), usedGrantIds = null }) {
  if (!grant || typeof grant !== 'object') {
    return { ok: false, code: 'MISSING_GRANT' };
  }
  if (!grant.grantId || !grant.clientId || !grant.coachId || !grant.renewalId) {
    return { ok: false, code: 'MALFORMED_GRANT' };
  }
  if (grant.revoked === true) {
    return { ok: false, code: 'GRANT_REVOKED' };
  }
  if (!Number.isFinite(Number(grant.expiresAt)) || Number(nowMs) > Number(grant.expiresAt)) {
    return { ok: false, code: 'GRANT_EXPIRED' };
  }
  if (grant.scope !== REQUIRED_SCOPE) {
    return { ok: false, code: 'INVALID_SCOPE' };
  }
  if (!actorUid || String(actorUid) !== String(grant.clientId)) {
    return { ok: false, code: 'CROSS_TENANT_FORBIDDEN' };
  }
  const hasUsed =
    (usedGrantIds instanceof Set && usedGrantIds.has(grant.grantId)) ||
    (Array.isArray(usedGrantIds) && usedGrantIds.includes(grant.grantId)) ||
    grant.usedAt != null;
  if (hasUsed) {
    return { ok: false, code: 'GRANT_ALREADY_CONSUMED' };
  }
  return { ok: true, code: 'GRANT_VALID' };
}

function validatePhotoSubmission({ files, grant, actorUid, nowMs = Date.now(), usedGrantIds = null, existingHashes = [] }) {
  const access = validateGrantAccess({ grant, actorUid, nowMs, usedGrantIds });
  if (!access.ok) {
    return { ok: false, code: access.code, acceptedFiles: [] };
  }

  if (!Array.isArray(files) || files.length === 0) {
    return { ok: false, code: 'NO_FILES', acceptedFiles: [] };
  }
  if (files.length > MAX_FILES_PER_GRANT) {
    return { ok: false, code: 'TOO_MANY_FILES', acceptedFiles: [] };
  }

  const seenHashes = new Set(Array.isArray(existingHashes) ? existingHashes : []);
  const acceptedFiles = [];

  for (let i = 0; i < files.length; i++) {
    const f = files[i] || {};
    const buf = toBuffer(f.bytes || f.buffer);
    if (buf.length > MAX_PHOTO_BYTES) {
      return { ok: false, code: 'FILE_EXCEEDS_MAX_BYTES', index: i, acceptedFiles: [] };
    }
    const magic = inspectImageMagicBytes(buf);
    if (!magic.valid) {
      return { ok: false, code: magic.reason, index: i, acceptedFiles: [] };
    }
    const sha256 = computeSha256Hex(buf);
    if (seenHashes.has(sha256)) {
      return { ok: false, code: 'DUPLICATE_PHOTO_SHA256', index: i, sha256, acceptedFiles: [] };
    }
    seenHashes.add(sha256);

    acceptedFiles.push({
      index: i,
      angle: ['frente', 'perfil', 'espalda'].includes(f.angle) ? f.angle : 'sin_angulo',
      detectedMime: magic.format,
      declaredMime: f.declaredMime || null,
      byteLength: buf.length,
      sha256,
      stripExifRequired: true,
      exifStripSpec: EXIF_STRIP_SPEC,
      storagePathPrefix: `exercise-media/${grant.coachId}/clients/${grant.clientId}/`,
    });
  }

  return {
    ok: true,
    code: 'SUBMISSION_VALID',
    grantId: grant.grantId,
    clientId: grant.clientId,
    coachId: grant.coachId,
    renewalId: grant.renewalId,
    acceptedFiles,
  };
}

module.exports = {
  MAX_FILES_PER_GRANT,
  MAX_PHOTO_BYTES,
  REQUIRED_SCOPE,
  EXIF_STRIP_SPEC,
  inspectImageMagicBytes,
  computeSha256Hex,
  validateGrantAccess,
  validatePhotoSubmission,
};
