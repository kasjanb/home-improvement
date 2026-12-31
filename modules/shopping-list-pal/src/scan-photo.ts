// Prepares receipt photos on the phone before anything is sent: applies the camera's rotation,
// shrinks large photos, paints over any areas the shopper covered, and re-encodes as a fresh JPEG.
// Re-encoding through a canvas drops all hidden photo details (EXIF), including location.

/** A cover drawn by the shopper, as fractions of the photo's width and height. */
export interface Cover { x: number; y: number; width: number; height: number }

export interface Photo {
  source: ImageBitmap | HTMLImageElement;
  width: number;
  height: number;
  covers: Cover[];
}

const MAX_SIDE = 3000;
const MAX_PIXELS = 4_500_000;
/** Keeps each photo comfortably under the Edge Function's per-photo limit. */
const MAX_BASE64 = 5_000_000;

export async function loadPhoto(file: File): Promise<Photo> {
  if (!file.type.startsWith('image/')) throw new Error('not an image');
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    return { source: bitmap, width: bitmap.width, height: bitmap.height, covers: [] };
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return { source: image, width: image.naturalWidth, height: image.naturalHeight, covers: [] };
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

/** Draws the photo with its covers painted solid, at the given size. */
export function paint(canvas: HTMLCanvasElement, photo: Photo, width: number, height: number) {
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  context.drawImage(photo.source, 0, 0, width, height);
  context.fillStyle = '#111';
  for (const cover of photo.covers) context.fillRect(cover.x * width, cover.y * height, cover.width * width, cover.height * height);
}

/** Returns the photo as base64 JPEG without hidden details, covers painted in. */
export async function exportPhoto(photo: Photo): Promise<{ mime_type: string; data: string }> {
  let scale = Math.min(1, MAX_SIDE / Math.max(photo.width, photo.height), Math.sqrt(MAX_PIXELS / (photo.width * photo.height)));
  for (let attempt = 0; attempt < 4; attempt++) {
    const canvas = document.createElement('canvas');
    paint(canvas, photo, Math.max(1, Math.round(photo.width * scale)), Math.max(1, Math.round(photo.height * scale)));
    const data = canvas.toDataURL('image/jpeg', attempt ? 0.75 : 0.85).split(',')[1] ?? '';
    if (data.length <= MAX_BASE64) return { mime_type: 'image/jpeg', data };
    scale *= 0.75;
  }
  throw new Error('photo too large');
}
