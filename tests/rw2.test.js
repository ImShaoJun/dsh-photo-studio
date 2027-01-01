import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { readRw2Preview } from '../src/host/rw2.js';
import { readJpegMetadata } from '../src/host/exif.js';

const jpeg = await sharp({ create: { width: 20, height: 10, channels: 3, background: '#efe3ae' } })
  .withExif({ IFD0: { Make: 'Panasonic', Model: 'DMC-TEST' }, IFD2: { DateTimeOriginal: '2026:12:05 10:01:00' } })
  .jpeg().toBuffer();

function fixture(tags = [{}], ifd = 24) {
  const file = Buffer.alloc(16384);
  file.set([0x49, 0x49, 0x55, 0]);
  file.writeUInt32LE(ifd, 4);
  file.writeUInt16LE(tags.length, ifd);
  tags.forEach(({ tag = 0x2e, type = 7, offset = 4096, length = jpeg.length }, i) => {
    const entry = ifd + 2 + 12 * i;
    file.writeUInt16LE(tag, entry);
    file.writeUInt16LE(type, entry + 2);
    file.writeUInt32LE(length, entry + 4);
    file.writeUInt32LE(offset, entry + 8);
  });
  return file;
}

function locate(file, reads = [], size = file.length) {
  return readRw2Preview({ size, read: async (offset, length) => {
    assert.ok(offset >= 0 && length > 0 && offset + length <= size);
    assert.ok(length <= 6144, 'no large allocations from untrusted tag values');
    reads.push([offset, length]);
    return file.subarray(offset, offset + length);
  } });
}

await test('RW2 locates the declared JPEG in a large RAW and reuses the JPEG metadata reader', async () => {
  const file = fixture([{ tag: 0x111, type: 4, offset: 0xffffffff }, {}, { tag: 0x118, type: 4 }]);
  file.set(jpeg, 128); // unrelated JPEG must not win a signature scan
  file.set(jpeg, 4096);
  const reads = [];
  const { offset, length } = await locate(file, reads, 80 * 1024 * 1024);
  assert.deepEqual({ offset, length }, { offset: 4096, length: jpeg.length });
  assert.deepEqual(reads, [[0, 1024], [4096, 3]]);
  const metadata = readJpegMetadata(file.subarray(offset, offset + length));
  assert.equal(metadata.model, 'DMC-TEST');
  assert.equal(metadata.capturedAt, '2026-12-05T10:01:00');
});

await test('RW2 follows only IFD0 and prefers JpgFromRaw to the newer second preview', async () => {
  const file = fixture([{ tag: 0x127, type: 1, offset: 8192 }, {}], 2048);
  file.set(jpeg, 4096);
  file.set(jpeg, 8192);
  assert.deepEqual(await locate(file), { offset: 4096, length: jpeg.length });
  file[4096] = 0;
  assert.deepEqual(await locate(file), { offset: 8192, length: jpeg.length });
  const short = fixture([{ offset: 128 }]);
  short.set(jpeg, 128);
  const reads = [];
  assert.equal((await locate(short, reads)).offset, 128);
  assert.equal(reads.length, 1);
});

await test('RW2 ignores missing, forged, unsupported, truncated, overlapping and oversized references', async () => {
  for (const tags of [[], [{ tag: 0x111 }], [{ type: 2 }], [{ length: 4 }], [{ offset: 16383 }],
    [{ offset: 0xffffffff }], [{ length: 0xffffffff }], [{ offset: 26 }]]) {
    const file = fixture(tags);
    file.set(jpeg, 4096);
    assert.equal(await locate(file), null);
  }
  const large = fixture([{ length: 20 * 1024 * 1024 + 1 }]);
  large.set(jpeg, 4096);
  assert.equal(await locate(large, [], 40 * 1024 * 1024), null);
  for (const [position, value] of [[0, 0xc9], [2, 42], [4, 4], [25, 3]]) {
    const file = fixture();
    file.set(jpeg, 4096);
    file[position] = value;
    assert.equal(await locate(file), null);
  }
  assert.equal(await locate(fixture()), null, 'JPEG signature absent');
  assert.equal(await locate(Buffer.alloc(7)), null);
  assert.equal(await locate(fixture([{}], 2048).subarray(0, 2055), [], 8192), null);
  assert.equal(await locate(fixture().subarray(0, 4097), [], 8192), null);
});

await test('RW2 propagates caller cancellation and file checks without reading additional bytes', async () => {
  const file = fixture();
  const controller = new AbortController();
  let reads = 0;
  const input = { size: file.length, signal: controller.signal, read: async (offset, length) => {
    reads++;
    controller.abort();
    return file.subarray(offset, offset + length);
  } };
  await assert.rejects(readRw2Preview(input), { name: 'AbortError' });
  await assert.rejects(readRw2Preview(input), { name: 'AbortError' });
  assert.equal(reads, 1);
  await assert.rejects(readRw2Preview({ size: file.length, read: async () => { throw new Error('file changed'); } }), /file changed/);
});
