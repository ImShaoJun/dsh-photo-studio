import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { sample } from '../src/shared/sample.js';
import { similarPhotos } from '../src/host/similar.js';
import { createPhotoBackend } from '../src/host/backend.js';

function fixture(n) {
  const rows = Array.from({ length: n }, (_, i) => ({
    assetId: 'p' + i, hasPreview: true, camera: 'Fixture',
    capturedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
  }));
  const album = { scanId: 'fixture', byAsset: new Map(rows.map(row => [row.assetId, row])), controller: new AbortController() };
  const args = { scanId: album.scanId, assetId: 'p0', assetIds: rows.map(row => row.assetId), excludeIds: ['p0'] };
  const signal = new AbortController().signal;
  return { rows, album, args, run: preview => similarPhotos(album, args, preview, signal) };
}

async function thumbnail(top, bottom) {
  const bytes = await sharp({ create: { width: 64, height: 64, channels: 3, background: top } })
    .composite([{ input: { create: { width: 64, height: 32, channels: 3, background: bottom } }, top: 32, left: 0 }])
    .jpeg().toBuffer();
  return { size: 'thumbnail', mime: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,' + bytes.toString('base64') };
}
const sea = await thumbnail('#75cfff', '#034369');

await test('similarity ranks color and composition locally and skips picks, RAW without a preview and unreadable files', async () => {
  const { rows, args, run } = fixture(9);
  const swapped = await thumbnail('#034369', '#75cfff');
  const nearby = await thumbnail('#76cfff', '#044569');
  const different = await thumbnail('#fa8412', '#692400');
  args.excludeIds.push('p4');
  rows[5].hasPreview = false;
  args.assetIds.pop();
  const reads = [];
  const result = await run(async (params, caller) => {
    assert.equal(caller, 'user');
    assert.equal(params.size, 'thumbnail');
    reads.push(params.assetId);
    if (params.assetId === 'p6') throw Object.assign(new Error('bad'), { code: 'INVALID_JPEG' });
    if (params.assetId === 'p7') return { ...sea, size: 'full' };
    return { p0: sea, p1: swapped, p2: different, p3: nearby }[params.assetId];
  });
  assert.equal(result.assetIds[0], 'p3');
  assert.equal(result.compared, 3);
  assert.deepEqual(reads, ['p0', 'p1', 'p2', 'p3', 'p6', 'p7']);
});

await test('only the nearest 24 eligible shots are read with two workers, even in a 2000-shot task', async () => {
  const { rows, args, run } = fixture(2000);
  rows[1].camera = 'Another body';
  rows[2].capturedAt = null;
  args.assetIds.reverse();
  let running = 0, peak = 0;
  const reads = [];
  const result = await run(async ({ assetId }) => {
    reads.push(assetId);
    peak = Math.max(peak, ++running);
    await new Promise(setImmediate);
    running--;
    return sea;
  });
  assert.equal(peak, 2);
  assert.equal(reads.length, 25);
  assert.equal(reads.at(-1), 'p26');
  assert.deepEqual(result, { compared: 24, assetIds: ['p3', 'p4', 'p5', 'p6', 'p7', 'p8'] });
});

await test('invalid scope cannot trigger reads and cancelling a rescan prevents further comparisons', async () => {
  const { album, args, run } = fixture(40);
  const outside = () => assert.fail('no reads');
  args.assetIds.push('unknown');
  await assert.rejects(run(outside), { code: 'INVALID_REQUEST' });
  args.assetIds.pop();
  args.excludeIds.push(...args.assetIds.slice(1));
  assert.deepEqual(await run(outside), { assetIds: [], compared: 0 });
  args.excludeIds = [];
  await assert.rejects(run(async ({ assetId }) => {
    if (assetId === 'p0') return sea;
    throw Object.assign(new Error('changed'), { code: 'FILE_CHANGED' });
  }), { code: 'FILE_CHANGED' });
  let calls = 0;
  await assert.rejects(run(async () => {
    if (++calls === 2) album.controller.abort();
    return sea;
  }), { name: 'AbortError' });
  assert.equal(calls, 2);
});

await test('owner can compare bundled samples without authorizing any folder or invoking a model', async t => {
  const backend = createPhotoBackend({ io: {}, rawDecoder: null });
  t.after(() => backend.close());
  const ids = sample.index.map(item => item.assetId);
  const args = { method: 'similarPhotos', scanId: 'sample', assetId: ids[0], assetIds: ids, excludeIds: ids.slice(0, 2) };
  await assert.rejects(backend.dispatch(args), { code: 'FORBIDDEN' });
  const result = await backend.dispatch(args, { caller: 'user' });
  assert.equal(result.compared, 4);
  assert.deepEqual(new Set(result.assetIds), new Set(ids.slice(2)));
  assert.equal((await backend.dispatch({ method: 'status' })).approved, false);
});
