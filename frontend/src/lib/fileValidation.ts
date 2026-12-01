export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

export const ALLOWED_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
export const MAX_UPLOAD_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB matching Supabase bucket policy

/** Sanitize user-supplied filename to strip traversal characters and unsafe symbols. */
export function sanitizeUploadFilename(filename: string): string {
  const base = (filename || 'image.jpg').replace(/\\/g, '/').split('/').pop() ?? 'image.jpg';
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^[._]+/, '');
  return cleaned.slice(0, 120) || 'image.jpg';
}

/** Validate uploaded image MIME type, extension, non-empty payload, and 10 MB limit. */
export function validateImageUpload(file: File): { valid: true } | { valid: false; error: string } {
  const safeName = sanitizeUploadFilename(file.name);
  const ext = safeName.includes('.') ? `.${safeName.split('.').pop()!.toLowerCase()}` : '';
  const mime = (file.type || '').toLowerCase().split(';')[0].trim();

  if (!ALLOWED_IMAGE_MIME_TYPES.has(mime) || !ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      error: `Unsupported image file "${safeName}". Only JPG, PNG, and WebP images are permitted.`,
    };
  }

  if (file.size <= 0) {
    return {
      valid: false,
      error: `Uploaded file "${safeName}" is empty.`,
    };
  }

  if (file.size > MAX_UPLOAD_SIZE_BYTES) {
    return {
      valid: false,
      error: `File "${safeName}" exceeds the 10 MB upload limit.`,
    };
  }

  return { valid: true };
}
