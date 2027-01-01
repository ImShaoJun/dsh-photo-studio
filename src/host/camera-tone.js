import sharp from 'sharp';
import { setImmediate } from 'node:timers/promises';

// Estimate global color only. The camera JPEG may have different geometry
// (lens correction, crop), so don't transfer pixels or assume alignment.
const sample = jpeg => sharp(jpeg, { limitInputPixels: 100_000_000 })
  .resize(224, 224, { fit: 'fill' }).toColourspace('srgb').removeAlpha().raw().toBuffer();

function channelCurve(from, to, channel) {
  const a = new Uint32Array(256), b = new Uint32Array(256);
  for (let i = channel; i < from.length; i += 3) {
    a[from[i]]++;
    b[to[i]]++;
  }
  const shift = new Float64Array(256);
  const map = Uint8Array.from({ length: 256 }, (_, i) => i);
  // A narrow source histogram gives too few anchors for a stable curve.
  if (a.filter(n => n > 0).length < 16) return map;
  let target = 0, rank = 0, below = 0, previous = 0;
  for (let v = 0; v < 256; v++) {
    if (!a[v]) continue;
    const midpoint = rank + a[v] / 2;
    while (target < 255 && below + b[target] < midpoint) below += b[target++];
    const level = target + (midpoint - below) / b[target] - 0.5;
    shift[v] = Math.min(28, Math.max(-28, level - v));
    // Ignore empty bins, and interpolate between observed samples.
    for (let j = previous + 1; j < v; j++) {
      shift[j] = shift[previous] + (shift[v] - shift[previous]) * (j - previous) / (v - previous);
    }
    previous = v;
    rank += a[v];
  }
  // Smooth noisy quantiles. Taper near both endpoints and keep the mapping
  // monotone so the correction cannot invert local detail.
  for (let v = 1; v < 255; v++) {
    let total = 0, weight = 0;
    for (let j = Math.max(0, v - 15); j <= Math.min(255, v + 15); j++) {
      const w = 16 - Math.abs(j - v);
      total += w * shift[j];
      weight += w;
    }
    const delta = 0.86 * total / weight * Math.min(1, v / 24, (255 - v) / 24);
    map[v] = Math.max(map[v - 1], Math.min(255, Math.round(v + delta)));
  }
  return map;
}

export async function cameraCurves(neutral, reference) {
  const from = await sample(neutral);
  const to = await sample(reference);
  return [0, 1, 2].map(c => channelCurve(from, to, c));
}

export async function correctCameraColors(image, curves, saturation, signal) {
  // Fade the color correction out for deliberate monochrome conversions.
  if (saturation <= -100) return image;
  const strength = Math.min(1, (100 + saturation) / 50);
  const [r, g, b] = curves.map(curve =>
    curve.map((value, i) => Math.round(i + strength * (value - i))));
  const { data, info } = await image.toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let start = 0; start < data.length; start += 3 * 262144) {
    signal.throwIfAborted();
    const end = Math.min(start + 3 * 262144, data.length);
    for (let i = start; i < end; i += 3) {
      data[i] = r[data[i]];
      data[i + 1] = g[data[i + 1]];
      data[i + 2] = b[data[i + 2]];
    }
    await setImmediate();
  }
  signal.throwIfAborted();
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } });
}
