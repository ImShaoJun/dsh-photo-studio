// Panasonic RW2 stores JpgFromRaw in the root IFD, with an optional second
// preview on newer cameras. Neither the raw strip nor a byte scan is needed.
// https://github.com/exiftool/exiftool/blob/master/lib/Image/ExifTool/PanasonicRaw.pm
const JPEG_TAGS = [0x002e, 0x0127];
const MAX_PREVIEW_BYTES = 20 * 1024 * 1024;

/** Locate a bounded JPEG range using the caller's already-checked file handle. */
export async function readRw2Preview({ size, read, signal }) {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(size) || size < 8) return null;

  // Most files fit the complete directory and JPEG signature in this prefix.
  // Never trust a tag's count as an allocation size or follow further IFDs.
  let prefix;
  async function range(offset, length) {
    if (offset > size - length) return null;
    if (prefix && offset + length <= prefix.length) return prefix.subarray(offset, offset + length);
    signal?.throwIfAborted();
    const data = await read(offset, length);
    signal?.throwIfAborted();
    return Buffer.isBuffer(data) && data.length === length ? data : null;
  }
  prefix = await range(0, Math.min(1024, size));
  // Compare raw bytes. Decoding as ASCII would mask the high bit of each byte.
  if (!prefix || prefix.readUInt32LE(0) !== 0x00554949) return null; // IIU\0
  const ifd = prefix.readUInt32LE(4);
  if (ifd < 8) return null;
  const count = (await range(ifd, 2))?.readUInt16LE(0);
  if (!count || count > 512) return null;
  const entries = await range(ifd + 2, 12 * count);
  if (!entries) return null;
  const end = ifd + 2 + entries.length + 4; // include next-IFD pointer
  const candidates = new Map();
  for (let i = 0; i < entries.length; i += 12) {
    const tag = entries.readUInt16LE(i);
    if (!JPEG_TAGS.includes(tag) || candidates.has(tag)) continue;
    const type = entries.readUInt16LE(i + 2);
    if (type !== 7 && type !== 1) continue; // UNDEFINED or BYTE
    const length = entries.readUInt32LE(i + 4), offset = entries.readUInt32LE(i + 8);
    if (length <= 4 || length > MAX_PREVIEW_BYTES || offset < end || offset > size - length) continue;
    candidates.set(tag, { offset, length });
  }
  for (const tag of JPEG_TAGS) {
    const preview = candidates.get(tag);
    if (!preview) continue;
    const start = await range(preview.offset, 3);
    if (start && start[0] === 0xff && start[1] === 0xd8 && start[2] === 0xff) return preview;
  }
  return null;
}
