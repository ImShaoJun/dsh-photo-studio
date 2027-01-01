import sharp from 'sharp';
import { setImmediate } from 'node:timers/promises';
import { adjustPixels } from '../shared/adjustments.js';

// Resize and orient a checked JPEG in the host. Never accept source bytes,
// a path or an output location from a client or model.
export async function renderPhoto(bytes, adjustments, signal, previewEdge) {
  signal.throwIfAborted();
  const edge = previewEdge ?? (adjustments ? 4096 : 1440);
  const image = sharp(bytes, { limitInputPixels: 100_000_000 })
    .autoOrient().resize(edge, edge, { fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb').removeAlpha().timeout({ seconds: 15 });
  let output = image;
  if (adjustments) {
    const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
    for (let start = 0; start < data.length; start += 3 * 262144) {
      signal.throwIfAborted();
      adjustPixels(data.subarray(start, start + 3 * 262144), 3, adjustments);
      await setImmediate();
    }
    output = sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } });
  }
  signal.throwIfAborted();
  const { data, info } = await output.jpeg({ quality: 94 }).toBuffer({ resolveWithObject: true });
  signal.throwIfAborted();
  return { width: info.width, height: info.height, dataUrl: 'data:image/jpeg;base64,' + data.toString('base64') };
}
