import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { createPhotoBackend } from '../src/host/backend.js';
import { readJpegMetadata } from '../src/host/exif.js';
import { createThumbnail } from '../src/host/thumbnails.js';

function jpegFixture(width, height) {
  return sharp({ create: { width, height, channels: 3, background: '#aabbcc' } }).jpeg().toBuffer();
}

async function jpegWithExif() {
  const body = await jpegFixture(800, 400);
  const tiff = Buffer.alloc(120);
  tiff.write('II');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(3, 8);
  function entry(start, tag, type, count, value) {
    tiff.writeUInt16LE(tag, start);
    tiff.writeUInt16LE(type, start + 2);
    tiff.writeUInt32LE(count, start + 4);
    tiff.writeUInt32LE(value, start + 8);
  }
  entry(10, 0x0110, 2, 11, 80);
  entry(22, 0x0112, 3, 1, 6);
  entry(34, 0x8769, 4, 1, 50);
  tiff.writeUInt16LE(1, 50);
  entry(52, 0x9003, 2, 20, 96);
  tiff.write('TestCamera\0', 80);
  tiff.write('2026:11:22 17:36:04\0', 96);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, 0]), Buffer.from('Exif\0\0'), tiff]);
  app1.writeUInt16BE(app1.length - 2, 2);
  return Buffer.concat([body.subarray(0, 2), app1, body.subarray(2)]);
}

await test('JPEG metadata distinguishes capture time from file time and tolerates partial headers', async () => {
  const full = await jpegWithExif();
  const exif = readJpegMetadata(full);
  assert.equal(exif.capturedAt, '2026-11-22T17:36:04');
  assert.equal(exif.timeOffset, null);
  assert.equal(exif.orientation, 6);
  assert.equal(exif.model, 'TestCamera');
  assert.deepEqual([exif.width, exif.height], [800, 400]);
  assert.equal(readJpegMetadata(full.subarray(0, 20)).status, 'missing');
  assert.equal(readJpegMetadata(Buffer.from('invalid')).status, 'unreadable');
});

await test('24 MP, portrait and panorama JPEGs produce bounded Host thumbnails', async () => {
  for (const [width, height] of [[6000, 4000], [4000, 6000], [24000, 3000]]) {
    const input = await jpegFixture(width, height);
    const output = await createThumbnail(input, new AbortController().signal);
    const meta = readJpegMetadata(output);
    assert.equal(Math.max(meta.width, meta.height), 640);
    assert.ok(Math.abs(meta.width / meta.height - width / height) < 0.02);
  }
  await assert.rejects(createThumbnail(Buffer.alloc(0), AbortSignal.abort()), { name: 'AbortError' });
});

await test('one approved index powers query, rotated/cacheable previews and human-only review', async () => {
  const parent = path.resolve('.photograph-host-tests');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'workflow-'));
  const selected = path.join(root, 'shoot');
  await fs.mkdir(selected);
  await fs.writeFile(path.join(selected, 'Frame.JPG'), await jpegWithExif());
  await fs.writeFile(path.join(selected, 'Frame.ARW'), 'original raw');
  await fs.writeFile(path.join(selected, 'Second.JPG'), await jpegFixture(8, 8));
  let opens = 0;
  const io = { ...fs, open(...args) { opens++; return fs.open(...args); } };
  const state = { marks: {}, reviews: {} };
  const store = {
    async loadAll() { return { tables: structuredClone(state) }; },
    async putRecord(table, key, value) { state[table][key] = structuredClone(value); },
  };
  const backend = createPhotoBackend({ store, allowRoot: root, paths: path, io });
  const user = { caller: 'user' };
  try {
    const result = await backend.dispatch({ method: 'scan', path: selected, confirmed: true }, user);
    const { scanId } = result;
    const filter = { groupBy: 'date', dateFrom: '2026-11-22', dateTo: '2026-11-22' };
    const summary = await backend.dispatch({ method: 'summarize', scanId, filters: filter });
    assert.deepEqual(summary.groups, [{ key: '2026-11-22', count: 1, jpegOnly: 0 }]);
    assert.equal(summary.counts.paired, 1);
    const page = await backend.dispatch({ method: 'query', scanId, limit: 1 });
    assert.equal(page.nextOffset, 1);
    assert.equal(page.unknownDate, 1);
    const [{ assetId, metadata }] = page.items;
    assert.equal(metadata.model, 'TestCamera');
    assert.equal(page.items[0].mark, 'unmarked');
    assert.ok(page.items[0].files.every(file => !Object.hasOwn(file, 'path')));
    const first = await backend.dispatch({ method: 'preview', scanId, assetId });
    assert.equal(first.size, 'thumbnail');
    const preview = readJpegMetadata(Buffer.from(first.dataUrl.split(',')[1], 'base64'));
    assert.deepEqual([preview.width, preview.height], [320, 640]);
    assert.equal(preview.orientation, undefined);
    const before = opens;
    assert.deepEqual(await backend.dispatch({ method: 'preview', scanId, assetId, size: 'thumbnail' }, user), first);
    assert.equal(opens, before, 'the Host reuses the generated JPEG without opening the original');
    const items = [{ assetId, suggestedMark: 'candidate', reason: 'Paired, with known capture time.' }];
    const { review } = await backend.dispatch({ method: 'propose', scanId, items });
    assert.equal((await backend.dispatch({ method: 'propose', scanId, items })).review.id, review.id);
    assert.equal(review.source, 'agent');
    assert.equal(review.status, 'pending');
    const decision = { method: 'resolveReview', scanId, reviewId: review.id, decision: 'accepted' };
    await assert.rejects(backend.dispatch(decision), { code: 'FORBIDDEN' });
    assert.equal((await backend.dispatch(decision, user)).review.status, 'accepted');
    assert.deepEqual((await backend.dispatch({ method: 'getMarks', scanId })).marks, {});
    const second = await backend.dispatch({ method: 'propose', scanId, items });
    await fs.writeFile(path.join(selected, 'Frame.ARW'), 'file changed');
    await assert.rejects(backend.dispatch({ ...decision, reviewId: second.review.id }, user), { code: 'FILE_CHANGED' });
    const rescan = await backend.dispatch({ method: 'scan', path: selected, confirmed: true }, user);
    assert.ok(rescan.reviews.some(item => item.id === review.id && item.status === 'accepted'));
    await assert.rejects(backend.dispatch({ method: 'preview', scanId, assetId }), { code: 'STALE_SCOPE' });
  } finally { await backend.close(); }
});
