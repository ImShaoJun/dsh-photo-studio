// Interactive approximation only. The source is a rendered ART image with
// the baseline settings already applied. Do not send this buffer to the host.
export const ART_SETTLE_MS = 350;
// Filmstrip navigation can cross several photos in one gesture. Let short
// hops settle without delaying the first photo or any slider interaction.
export const PHOTO_SWITCH_MS = 140;
export const LIVE_EDGE = 960;

// An RPC can acknowledge cancellation before the native process has closed.
// Retry only explicit renderer contention, never disk/decoder errors or writes.
const RENDER_RECHECK_MS = [120, 240, 480, 800, 1200, 1800, 2500];
async function renderWhenFree(signal, start) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try { return await start(); }
    catch (error) {
      signal.throwIfAborted();
      if (!['RAW_BUSY', 'BUSY'].includes(error.code) || attempt >= RENDER_RECHECK_MS.length) throw error;
      await new Promise(resolve => {
        const done = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', done);
          resolve();
        };
        const timer = setTimeout(done, RENDER_RECHECK_MS[attempt]);
        signal.addEventListener('abort', done, { once: true });
      });
    }
  }
}

// One active request per open album, across editor remounts and proof views.
// Waiters recheck their own lifetime before doing any work; this retains no
// pixels and never enqueues a host render for a photo the user skipped.
export async function runPhotoRender(slot, signal, start) {
  while (slot.running) {
    await slot.running;
    signal.throwIfAborted();
  }
  signal.throwIfAborted();
  const request = renderWhenFree(signal, start);
  slot.running = request.then(() => {}, () => {});
  try { return await request; }
  finally { slot.running = null; }
}

export function makeLivePreview(from) {
  const bias = new Float32Array(256), gain = new Float32Array(256);
  const warm = new Float32Array(256);
  const clamp = x => Math.max(0, Math.min(1, x));
  return function preview(source, output, to) {
    const exposure = 2 ** (1.35 * (to.exposure - from.exposure));
    const contrast = (to.contrast - from.contrast) * 0.026;
    const saturation = to.saturation === from.saturation ? 1 :
      Math.min(4, (100 + to.saturation) / Math.max(1, 100 + from.saturation));
    const warmth = (to.warmth - from.warmth) * 0.004;
    // Soft exposure roll-off, an S curve, and separate lobes for lights
    // and darks. Approximate in display space; ART works on sensor data.
    for (let i = 0; i < 256; i++) {
      const x = i / 255;
      const lit = x * exposure / (1 + x * (exposure - 1));
      const zone = lit < 0.5 ? to.shadows - from.shadows : to.highlights - from.highlights;
      const y = clamp(lit + (lit - 0.63) * lit * (1 - lit) * contrast +
        Math.abs(Math.sin(lit * Math.PI * 2)) * zone * 0.0013);
      const scale = saturation * Math.min(2, (y + 0.18) / (x + 0.18));
      gain[i] = scale;
      bias[i] = 255 * y - scale * i;
      warm[i] = warmth * i * (1 - x);
    }
    for (let i = 0; i < source.length; i += 4) {
      const r = source[i], g = source[i + 1], b = source[i + 2];
      const luma = (54 * r + 183 * g + 19 * b + 128) >> 8;
      const k = gain[luma], offset = bias[luma];
      output[i] = offset + k * r + warm[r];
      output[i + 1] = offset + k * g;
      output[i + 2] = offset + k * b - warm[b];
      output[i + 3] = source[i + 3];
    }
  };
}
