// JPEGs are already compressed. Keep each completed file as an immutable
// Blob, then assemble a standard ZIP (store, UTF-8) without another giant
// buffer or keeping decoded pixels and base64 strings for the whole shoot.
const zipTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let bit = 0; bit < 8; ++bit) i = i & 1 ? 0xedb88320 ^ (i >>> 1) : i >>> 1;
  return i;
});

export function jpegPart(name, bytes) {
  if (!bytes.length || bytes[0] !== 255 || bytes[1] !== 216 || /[/\\]/.test(name)) throw new Error('Invalid JPEG');
  let crc = -1;
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ zipTable[(crc ^ bytes[i]) & 255];
  return { name, crc: (crc ^ -1) >>> 0, blob: new Blob([bytes], { type: 'image/jpeg' }) };
}

export function jpegArchive(entries) {
  if (!entries.length || entries.length > 20) throw new RangeError('Invalid selection size');
  const files = [], directory = [];
  let offset = 0, length = 0;
  const encoder = new TextEncoder();
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x800, true);
    local.setUint16(12, 33, true); // 1980-01-01, never the EXIF date
    local.setUint32(14, entry.crc, true);
    local.setUint32(18, entry.blob.size, true);
    local.setUint32(22, entry.blob.size, true);
    local.setUint16(26, name.length, true);
    const header = new DataView(new ArrayBuffer(46));
    header.setUint32(0, 0x02014b50, true);
    header.setUint16(4, 20, true);
    new Uint8Array(header.buffer, 6, 26).set(new Uint8Array(local.buffer, 4));
    header.setUint32(42, offset, true);
    files.push(local, name, entry.blob);
    directory.push(header, name);
    offset += 30 + name.length + entry.blob.size;
    length += 46 + name.length;
    if (offset + length >= 2 ** 32 || name.length > 65535) throw new RangeError('ZIP too large');
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, length, true);
  end.setUint32(16, offset, true);
  return new Blob([...files, ...directory, end], { type: 'application/zip' });
}
