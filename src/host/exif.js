const EXIF = Buffer.from('Exif\0\0', 'ascii');
const FRAME = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function captureTime(value) {
  const match = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(value ?? '');
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match;
  const date = `${year}-${month}-${day}`;
  const time = `${date}T${hour}:${minute}:${second}`;
  const check = new Date(time + 'Z');
  return Number.isFinite(check.getTime()) && check.toISOString().startsWith(time) ? time : null;
}

function readTiff(bytes) {
  if (bytes.length < 8) return {};
  const order = bytes.toString('ascii', 0, 2);
  if (order !== 'II' && order !== 'MM') return {};
  const word = offset => order === 'II' ? bytes.readUInt16LE(offset) : bytes.readUInt16BE(offset);
  const long = offset => order === 'II' ? bytes.readUInt32LE(offset) : bytes.readUInt32BE(offset);
  if (word(2) !== 42) return {};
  function table(offset) {
    const tags = new Map();
    if (offset < 8 || offset + 2 > bytes.length) return tags;
    const count = word(offset);
    if (count > 512 || offset + 2 + count * 12 > bytes.length) return tags;
    for (let i = 0; i < count; i++) {
      const cursor = offset + 2 + 12 * i;
      const tag = word(cursor), type = word(cursor + 2), count = long(cursor + 4);
      const value = cursor + 8;
      if (type === 2 && count > 0 && count <= 256) {
        const start = count <= 4 ? value : long(value);
        if (start + count <= bytes.length) {
          const text = bytes.toString('utf8', start, start + count).replace(/[\x00-\x1f\x7f]/g, ' ').trim();
          if (text) tags.set(tag, text);
        }
      } else if (count === 1 && type === 3) tags.set(tag, word(value));
      else if (count === 1 && type === 4) tags.set(tag, long(value));
      else if (count === 1 && type === 5) {
        const start = long(value);
        if (start + 8 <= bytes.length && long(start + 4)) tags.set(tag, long(start) / long(start + 4));
      }
    }
    return tags;
  }
  const base = table(long(4));
  const exif = table(base.get(0x8769) ?? 0);
  const text = (set, tag) => typeof set.get(tag) === 'string' ? set.get(tag) : null;
  const number = (set, tag) => typeof set.get(tag) === 'number' ? set.get(tag) : null;
  const capturedAt = captureTime(text(exif, 0x9003));
  const offset = text(exif, 0x9011);
  return {
    capturedAt,
    timeOffset: capturedAt && /^[+-](?:0\d|1[0-4]):[0-5]\d$/.test(offset ?? '') ? offset : null,
    make: text(base, 0x010f), model: text(base, 0x0110), lens: text(exif, 0xa434),
    orientation: number(base, 0x0112),
    iso: number(exif, 0x8827), aperture: number(exif, 0x829d),
    exposureSeconds: number(exif, 0x829a), focalLengthMm: number(exif, 0x920a),
  };
}

/** Read a bounded JPEG header, without decoding pixels or reading GPS and other private tags. */
export function readJpegMetadata(bytes) {
  if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    return { status: 'unreadable' };
  }
  let offset = 2, exif = {}, width = null, height = null;
  while (offset + 4 <= bytes.length && bytes[offset++] === 0xff) {
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = bytes.readUInt16BE(offset);
    const start = offset + 2, end = offset + length;
    if (length < 2 || end > bytes.length) break;
    if (marker === 0xe1 && end - start >= 14 && bytes.subarray(start, start + 6).equals(EXIF)) {
      exif = readTiff(bytes.subarray(start + 6, end));
    }
    if (FRAME.has(marker) && end - start >= 5) {
      height = bytes.readUInt16BE(start + 1) || null;
      width = bytes.readUInt16BE(start + 3) || null;
    }
    offset = end;
  }
  const status = Object.entries(exif).some(([key, value]) => key !== 'orientation' && value != null) ? 'indexed' : 'missing';
  return { ...exif, status, width, height };
}
