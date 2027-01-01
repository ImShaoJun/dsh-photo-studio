// Global display-referred corrections for an sRGB JPEG. Preview and export
// use the same math; original pixels are never the destination of a save.
export const PHOTO_CONTROLS = [
  ['exposure', '曝光', 'Exposure', 2, 0.05],
  ['highlights', '高光', 'Highlights', 100, 1],
  ['shadows', '阴影', 'Shadows', 100, 1],
  ['contrast', '对比度', 'Contrast', 100, 1],
  ['warmth', '冷暖', 'Warmth', 100, 1],
  ['saturation', '饱和度', 'Saturation', 100, 1],
];

// Only offer camera matching where the scan verified an embedded preview.
export function hasCameraPreview(row) {
  return row?.previewSource === 'rw2-embedded' && row.hasPreview === true &&
    row.files.some(file => file.kind === 'raw' && /\.rw2$/i.test(file.name));
}

export function pairedRw2(row) {
  if (row?.pair !== 'paired' || row.previewSource !== 'jpeg') return false;
  const raws = row.files.filter(file => file.kind === 'raw');
  return raws.length === 1 && /\.rw2$/i.test(raws[0].name);
}

export function usesArt(engine) {
  return engine === 'art' || engine === 'art-camera';
}

export function photoSettings(input = {}) {
  const result = {};
  for (const [key, , , limit, step] of PHOTO_CONTROLS) {
    const value = input?.[key];
    const bounded = Number.isFinite(value) ? Math.max(-limit, Math.min(limit, value)) : 0;
    result[key] = Number((Math.round(bounded / step) * step).toFixed(2));
  }
  return result;
}

export function adjustPixels(bytes, stride, settings) {
  const p = photoSettings(settings);
  if (Object.values(p).every(v => !v)) return;
  const exposure = 2 ** (p.exposure / 2.2), contrast = 1 + p.contrast / 150;
  const saturation = 1 + p.saturation / 100;
  const red = 1 + p.warmth * 0.0017, blue = 1 - p.warmth * 0.0017;
  const clamp = value => Math.max(0, Math.min(255, Math.round(value)));
  // Smooth masks leave black anchored and taper through the midtones.
  const tones = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    const shadows = x * (1 - x) ** 3 * 1.9;
    const highlights = x ** 3 * (1.1 - x) * 1.55;
    const y = (x * exposure - 0.46) * contrast + 0.46;
    tones[i] = 255 * (y + (p.shadows * shadows + p.highlights * highlights) / 100);
  }
  for (let i = 0; i < bytes.length; i += stride) {
    const r = bytes[i], g = bytes[i + 1], b = bytes[i + 2];
    const luma = (54 * r + 183 * g + 19 * b + 128) >> 8;
    const light = tones[luma];
    bytes[i] = clamp((light + (r - luma) * saturation * exposure) * red);
    bytes[i + 1] = clamp(light + (g - luma) * saturation * exposure);
    bytes[i + 2] = clamp((light + (b - luma) * saturation * exposure) * blue);
  }
}
