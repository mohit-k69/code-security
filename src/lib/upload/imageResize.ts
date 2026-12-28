/**
 * Prepares a picture for reading: phone photos are often larger than the reading server
 * accepts, so the browser shrinks them first.
 *
 * - The longest side is kept at OCR_MAX_LONG_SIDE pixels at most: enough for code to stay sharp.
 * - The result stays under OCR_MAX_IMAGE_BYTES: Vercel takes requests up to 4.5 MB, and sending
 *   a picture as text (base64) makes it about a third larger.
 * - JPEG and WebP pictures are always redrawn: that turns a sideways phone photo upright and
 *   leaves out what the camera stored in the file (such as where the photo was taken). One that
 *   can't be redrawn is never sent as it is.
 *   A PNG screenshot that is small enough is sent as it is.
 */

export const OCR_MAX_LONG_SIDE = 2400;
export const OCR_MAX_IMAGE_BYTES = 3 * 1024 * 1024;

export type PreparedImage =
  | { ok: true; bytes: Uint8Array; mimeType: string; width?: number; height?: number; redrawn: boolean }
  | { ok: false; reason: 'too_large' | 'cant_open' };

/** Width and height scaled down (never up) so the longest side is at most maxSide. */
export function fitWithin(width: number, height: number, maxSide: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (!(longest > maxSide)) return { width, height };
  const scale = maxSide / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Whether the picture must be redrawn before it is sent (see the notes at the top). */
export function needsRedraw(mimeType: string, size: number, width?: number, height?: number): boolean {
  if (mimeType !== 'image/png') return true;
  if (size > OCR_MAX_IMAGE_BYTES) return true;
  return Boolean(width && height && Math.max(width, height) > OCR_MAX_LONG_SIDE);
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

async function decode(bytes: Uint8Array, mimeType: string): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  try {
    const img = new Image();
    img.src = url;
    // Browsers apply the photo's own rotation when they decode and draw an <img>.
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Shrinks and redraws the picture when needed. When it can't be redrawn, a PNG small enough to
 * send goes as it is; a photo doesn't, as it may hold where it was taken.
 */
export async function prepareImageForOcr(bytes: Uint8Array, mimeType: string, width?: number, height?: number): Promise<PreparedImage> {
  const original: PreparedImage = { ok: true, bytes, mimeType, width, height, redrawn: false };
  if (!needsRedraw(mimeType, bytes.byteLength, width, height)) return original;
  const fallback: PreparedImage = mimeType !== 'image/png'
    ? { ok: false, reason: 'cant_open' }
    : bytes.byteLength <= OCR_MAX_IMAGE_BYTES ? original : { ok: false, reason: 'too_large' };
  if (typeof document === 'undefined' || typeof Image === 'undefined') return fallback;

  let img: HTMLImageElement;
  try {
    img = await decode(bytes, mimeType);
  } catch {
    return fallback;
  }

  let size = fitWithin(img.naturalWidth, img.naturalHeight, OCR_MAX_LONG_SIDE);
  // A PNG stays a PNG (sharpest for screenshots) unless it is still too large.
  const attempts: Array<{ type: string; quality?: number }> = mimeType === 'image/png'
    ? [{ type: 'image/png' }, { type: 'image/jpeg', quality: 0.9 }, { type: 'image/jpeg', quality: 0.8 }]
    : [{ type: 'image/jpeg', quality: 0.9 }, { type: 'image/jpeg', quality: 0.8 }];

  // Smaller and smaller until it fits; a picture that never does is reported as too large.
  for (let round = 0; round < 4; round++) {
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return fallback;
    ctx.imageSmoothingQuality = 'high';
    // JPEG has no transparency: see-through parts of a PNG would turn black without a background.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.drawImage(img, 0, 0, size.width, size.height);

    for (const attempt of attempts) {
      const blob = await canvasToBlob(canvas, attempt.type, attempt.quality);
      if (blob && blob.size <= OCR_MAX_IMAGE_BYTES) {
        return {
          ok: true,
          bytes: new Uint8Array(await blob.arrayBuffer()),
          mimeType: blob.type || attempt.type,
          width: size.width,
          height: size.height,
          redrawn: true,
        };
      }
    }
    size = fitWithin(size.width, size.height, Math.round(Math.max(size.width, size.height) * 0.75));
  }
  return { ok: false, reason: 'too_large' };
}
