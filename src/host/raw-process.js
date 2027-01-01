// One-shot child process. Loading a native addon or decoding a malformed
// original must not bring down the DSH process or hold its memory afterwards.
import { freemem } from 'node:os';
import { LibRaw } from 'lightdrift-libraw';

const [size, pixelLimit, outputLimit] = process.argv.slice(2).map(Number);
async function render() {
  const input = Buffer.allocUnsafe(size);
  let offset = 0;
  for await (const chunk of process.stdin) {
    if (offset + chunk.length > size) return 1;
    input.set(chunk, offset);
    offset += chunk.length;
  }
  if (offset !== size) return 1;
  const raw = new LibRaw();
  try {
    await raw.openBuffer(input);
    const { rawWidth, rawHeight, width, height } = await raw.getMetadata();
    const pixels = Math.max(rawWidth * rawHeight, width * height);
    // A conservative headroom check, not a claim that native allocations are constant.
    if (!(pixels > 0 && pixels <= pixelLimit) || freemem() < pixels * 32 + 128 * 1024 * 1024) return 2;
    await raw.setOutputParams({ use_camera_wb: true, output_color: 1, output_bps: 8 });
    await raw.unpack();
    const image = await raw.createJPEGBuffer({ quality: 90 });
    if (image.source !== 'processed' || image.format !== 'jpeg') return 1;
    if (image.data.length > outputLimit) return 3;
    process.stdout.write(image.data);
    return 0;
  } finally { await raw.close(); }
}

try { process.exitCode = await render(); } catch { process.exitCode = 1; }
