import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { createPhotoBackend, LIMITS } from '../src/host/backend.js';
import { analyzePhotos, attachThumbnail } from '../src/host/analysis.js';
import { decodeRaw, RAW_FILE_LIMIT } from '../src/host/decode-raw.js';
import { readJpegMetadata } from '../src/host/exif.js';

const base = path.resolve('.photograph-host-tests');
const user = { caller: 'user' };
const image = await sharp({ create: { width: 1600, height: 800, channels: 3, background: '#8395b1' } })
  .withExif({ IFD0: { Make: 'Panasonic', Model: 'Fixture' }, IFD2: { DateTimeOriginal: '2026:12:01 10:20:30' } })
  .withMetadata({ orientation: 6 }).jpeg().toBuffer();
const rw2 = Buffer.alloc(4096 + image.length + 300);
rw2.set([0x49, 0x49, 0x55, 0, 24]);
rw2.writeUInt16LE(1, 24);
rw2.writeUInt16LE(0x2e, 26);
rw2.writeUInt16LE(7, 28);
rw2.writeUInt32LE(image.length, 30);
rw2.writeUInt32LE(4096, 34);
rw2.set(image, 4096);
rw2.fill(0xfa, 4096 + image.length);

async function setup(t, rawDecoder, analyzePhotos, overrides = {}) {
  await fs.mkdir(base, { recursive: true });
  const root = await fs.mkdtemp(path.join(base, 'rw2-'));
  const dir = path.join(root, 'shoot');
  await fs.mkdir(dir);
  for (const [name, contents] of [['Single.RW2', rw2], ['Pair.RW2', rw2], ['Pair.JPG', image],
    ['Other.ARW', 'synthetic'], ['Broken.rw2', Buffer.alloc(50)], ['File.JPG', image]]) {
    await fs.writeFile(path.join(dir, name), contents);
  }
  // A genuine RAW may be much larger than the preview limit.
  await fs.truncate(path.join(dir, 'Single.RW2'), LIMITS.previewBytes + 1024);
  const reads = [];
  const io = { ...fs, async open(file, flags) {
    assert.equal(flags, 'r');
    const handle = await fs.open(file, flags);
    const read = handle.read.bind(handle);
    handle.read = async (b, o, n, pos) => {
      reads.push({ file: path.basename(file), pos, n });
      return read(b, o, n, pos);
    };
    return handle;
  } };
  const store = { async loadAll() { return { tables: {} }; } };
  const backend = createPhotoBackend({ allowRoot: root, paths: path, io, store, rawDecoder, analyzePhotos, ...overrides });
  t.after(async () => {
    await backend.close();
    if (path.dirname(root) === base && path.basename(root).startsWith('rw2-')) await fs.rm(root, { recursive: true, force: true });
  });
  const scan = () => backend.dispatch({ method: 'scan', confirmed: true, path: dir }, user);
  const result = await scan();
  const call = (method, args, actor = user) => backend.dispatch({ method, scanId: result.scanId, ...args }, actor);
  const photo = name => result.index.find(item => item.files.some(f => f.name === name));
  return { result, photo, scan, call, reads, dir, close: () => backend.close() };
}

await test('analysis respects explicit index-only, legacy automatic and direct thumbnail modes', async t => {
  const calls = [], images = [], replies = [];
  const services = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'test' }) },
    attachments: { async saveImages(files) {
      images.push(...files.map(file => file.data));
      return [{ attachmentId: 'thumbnail-' + images.length }];
    } },
    llm: { async prepareCall() {
      return { inputModalities: ['text', 'image'], async *stream({ system, messages }) {
        calls.push({ system, content: messages[0].content });
        yield { type: 'block-end', index: 0, block: { type: 'text', text: JSON.stringify(replies.shift()) } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      } };
    } },
  };
  const ctx = { get: name => services[name] };
  const { photo, call, reads } = await setup(t, () => assert.fail('never decode RAW for AI'), args => analyzePhotos(ctx, args));
  const raw = photo('Single.RW2').assetId, pair = photo('Pair.JPG').assetId;
  const args = { request: '选出最好看的一张', assetIds: [raw, pair], withImages: false };
  const before = reads.length;
  await assert.rejects(call('analyze', { ...args, withImages: 'false' }), { code: 'INVALID_REQUEST' });
  replies.push({ inspect: true, suggestions: [{ photo: 1, reason: 'unsupported' }] }, { summary: '索引里有一组配对。' });
  const result = await call('analyze', args);
  assert.equal(result.inspected, 0);
  assert.equal(result.review, undefined);
  assert.match(result.summary, /仅分析索引.*2 张照片.*1 张有 RAW 和 JPEG 配对/);
  assert.equal((await call('analyze', args)).summary, '索引里有一组配对。');
  assert.equal(calls.length, 2);
  for (const { system, content } of calls) {
    assert.match(system, /Do not request images/);
    assert.doesNotMatch(system, /inspect/);
    assert.deepEqual(content.map(part => part.type), ['text']);
    assert.doesNotMatch(content[0].text, /data:image|assetId|scanId|\.photograph-host-tests/);
  }
  assert.equal(reads.length, before);
  assert.deepEqual(images, []);

  replies.push({ inspect: true }, { summary: '自动看图' }, { summary: '直接看图' });
  const legacy = await call('analyze', { request: args.request, assetIds: [raw] });
  assert.equal(legacy.inspected, 1);
  assert.match(calls[2].system, /"inspect":true/);
  assert.deepEqual(calls[2].content.map(part => part.type), ['text']);
  const direct = await call('analyze', { ...args, assetIds: [pair], withImages: true });
  assert.equal(direct.inspected, 1);
  assert.equal(calls.length, 5);
  assert.equal(images.length, 2);
  for (const i of [3, 4]) assert.deepEqual(calls[i].content.map(part => part.type), ['text', 'text', 'image']);
  for (const bytes of images) {
    const meta = await sharp(bytes).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height, meta.exif], ['jpeg', 320, 640, undefined]);
    assert.ok(!bytes.equals(image));
  }
  const full = await call('preview', { assetId: raw, size: 'full' });
  await assert.rejects(attachThumbnail(ctx, full), /缩略图/);
  await assert.rejects(attachThumbnail(ctx, { ...full, size: 'thumbnail' }), /缩略图/);
  await assert.rejects(attachThumbnail(ctx, { ...full, size: 'thumbnail', dataUrl: 'data:image/jpeg;base64,' + rw2.toString('base64') }), /缩略图/);
  assert.equal(images.length, 2);
  await attachThumbnail(ctx, await call('preview', { assetId: pair, size: 'full' }, { caller: 'agent' }));
  assert.ok(images[2].equals(images[1]));
  const readsBeforeSample = reads.length;
  replies.push({ summary: '海边样片' });
  const demo = await call('analyze', { scanId: 'sample', request: args.request, withImages: true });
  assert.equal(demo.inspected, 6);
  assert.equal(reads.length, readsBeforeSample, 'demo analysis uses only the bundled atlas');
  assert.equal(images.length, 4, 'the six samples fit on a single sheet');
  assert.equal(calls.at(-1).content.at(-1).type, 'image');
});

await test('RW2 camera matching keeps preview, edit history, AI thumbnails and export on the same engine', async t => {
  const renders = [];
  const tasks = {};
  const taskStore = { async loadAll() { return { tables: { tasks } }; },
    async putRecord(table, id, value) { tasks[id] = structuredClone(value); } };
  const { call, photo } = await setup(t, null, null, {
    taskStore,
    art: { version: 'test', async render({ cameraMatch, exportCopy, raw, extension, settings, curves, readReference }) {
      assert.equal(raw, true);
      assert.equal(extension, 'rw2');
      if (cameraMatch) {
        assert.ok((await readReference()).equals(image));
        assert.equal(Boolean(curves), renders.some(r => r.cameraMatch));
      } else assert.equal(readReference, undefined);
      renders.push({ cameraMatch, exportCopy, settings });
      return { bytes: image, elapsedMs: 20, curves: cameraMatch ? [1, 2, 3] : undefined };
    } },
    modelKey: () => 'offline',
    async advisePhoto({ engine, readPreview, rows, phase }) {
      assert.equal(engine, 'art-camera');
      const preview = await readPreview(rows[0].assetId);
      assert.equal(preview.engine, engine);
      assert.equal(preview.size, 'thumbnail');
      return phase === 'plan' ? { summary: 'check light', steps: [
        { title: 'sky', reason: 'protect detail', check: 'clouds', adjustments: { highlights: -25 } },
      ] } : { action: 'finish', summary: 'done' };
    },
  });
  const assetId = photo('Single.RW2').assetId, other = photo('File.JPG').assetId;
  let { task } = await call('createTask', { name: 'Test', count: 2 });
  async function change(method, args = {}) {
    const plan = task.photoEdits?.[assetId]?.plan;
    const result = await call(method, { engine: 'art-camera', assetId, taskId: task.id, revision: task.revision,
      versionId: task.currentId, withImages: true, reviewRender: true, planId: plan?.id, step: plan?.index, ...args });
    if (result.task) task = result.task;
    return result;
  }
  await change('saveTaskSelection', { assetIds: [assetId, other] });
  await assert.rejects(change('photoEditImage', { assetId: other }), { code: 'INVALID_TASK' });
  await change('photoEditImage', { engine: 'art' });
  assert.equal('curves' in (await change('photoEditImage')), false);
  assert.deepEqual(renders.map(r => r.cameraMatch), [false, true]);
  assert.equal((await change('photoEditImage')).cached, true);
  assert.equal((await change('photoEditImage', { engine: 'art' })).cached, true);
  await change('planPhoto', { request: 'check highlights' });
  await assert.rejects(change('applyPhotoStep', { engine: 'art' }), { code: 'INVALID_EDIT_PLAN' });
  await change('applyPhotoStep');
  const settings = { highlights: -25 };
  await change('reviewPhotoStep', { settings });
  await change('savePhotoEdit', { settings });
  await change('photoEditImage', { settings, exportCopy: true });
  const record = tasks[task.id].photoEdits[assetId];
  assert.equal(record.savedEngine, 'art-camera');
  assert.equal(record.messages[0].engine, 'art-camera');
  assert.equal(record.plan.state, 'done');
  assert.ok(renders.slice(1).every(r => r.cameraMatch));
  assert.equal(renders.at(-1).settings.highlights, -25);
  assert.equal(renders.at(-1).exportCopy, true);
});

await test('cold edited RW2 reuses its neutral camera frame only in the bounded preview cache', async t => {
  const calls = [];
  const { call, photo } = await setup(t, null, null, {
    taskStore: { async loadAll() { return { tables: {} }; }, async putRecord() {} },
    art: { version: 'test', async render({ settings, cameraMatch, curves, exportCopy }) {
      calls.push({ settings, cameraMatch, exportCopy });
      return { bytes: image, curves: cameraMatch ? [1, 2, 3] : undefined,
        neutralPreview: cameraMatch && !curves ? { bytes: Buffer.from('neutral'), width: 1440, advice: { luma05: 12 } } : undefined };
    } },
  });
  const assetId = photo('Single.RW2').assetId;
  let { task } = await call('createTask', { name: 'Compare', count: 1 });
  task = (await call('saveTaskSelection', { taskId: task.id, revision: task.revision, assetIds: [assetId] })).task;
  const render = (settings, options) => call('photoEditImage', { taskId: task.id, revision: task.revision,
    versionId: task.currentId, assetId, engine: 'art-camera', settings, ...options });
  const adjusted = await render({ saturation: -20 });
  assert.equal('neutralPreview' in adjusted, false);
  const before = await render({});
  assert.equal(before.cached, true);
  assert.equal(before.width, 1440);
  assert.equal(before.source, 'raw');
  assert.equal(before.advice.luma05, 12);
  assert.notEqual(before.dataUrl, adjusted.dataUrl);
  assert.equal(calls.length, 1);
  await render({}, { exportCopy: true });
  await render({}, { engine: 'art' });
  assert.equal(calls.length, 3, 'full export and plain ART must render independently');
  for (const warmth of [1, 2, 3]) await render({ warmth });
  await render({});
  assert.equal(calls.length, 7, 'after four other previews the neutral frame must be evicted');
});

await test('paired RW2 stays unopened in the grid and supplies its own embedded comparison only to the editor', async t => {
  let rendered = 0;
  const f = await setup(t, null, null, {
    taskStore: { async loadAll() { return { tables: {} }; }, async putRecord() {} },
    art: { version: 'fixture', async render({ readReference, cameraMatch }) {
      assert.equal(cameraMatch, true);
      assert.ok((await readReference()).equals(image));
      rendered++;
      return { bytes: image };
    } },
  });
  const paired = f.photo('Pair.RW2'), assetId = paired.assetId;
  let { task } = await f.call('createTask', { name: 'Paired', count: 1 });
  task = (await f.call('saveTaskSelection', { taskId: task.id, revision: task.revision, assetIds: [assetId] })).task;
  const target = { taskId: task.id, revision: task.revision, versionId: task.currentId, assetId };
  const reads = () => f.reads.filter(r => r.file === 'Pair.RW2').length;
  await f.call('preview', { assetId, size: 'thumbnail' });
  await assert.rejects(f.call('photoEditSource', target, { caller: 'agent' }), { code: 'FORBIDDEN' });
  await assert.rejects(f.call('photoEditSource', { ...target, assetId: f.photo('Single.RW2').assetId }), { code: 'INVALID_TASK' });
  assert.equal(reads(), 0);
  assert.deepEqual(await f.call('photoEditSource', target), { camera: true });
  assert.ok(reads() > 0);
  const probeReads = reads();
  await f.call('photoEditSource', target);
  assert.equal(reads(), probeReads);
  const reference = await f.call('photoEditImage', { ...target, cameraReference: true, engine: 'quick' });
  assert.match(reference.dataUrl, /^data:image\/jpeg/);
  assert.equal(f.reads.at(-1).file, 'Pair.RW2');
  assert.equal(rendered, 0);
  await assert.rejects(f.call('photoEditImage', { ...target, cameraReference: true, exportCopy: true }), { code: 'INVALID_TASK' });
  await f.call('photoEditImage', { ...target, engine: 'art-camera' });
  assert.equal(rendered, 1);
  assert.equal(paired.previewSource, 'jpeg');
  await fs.writeFile(path.join(f.dir, 'Pair.RW2'), 'changed');
  await assert.rejects(f.call('photoEditImage', { ...target, cameraReference: true }), { code: 'FILE_CHANGED' });
});

await test('RW2 provides bounded camera previews and EXIF independently of the optional full decoder', async t => {
  const { result, photo, call, reads, dir, scan } = await setup(t, null);
  const single = photo('Single.RW2');
  const { assetId } = single;
  assert.equal(single.canDecodeRaw, false);
  assert.equal(single.previewSource, 'rw2-embedded');
  assert.equal(single.metadataFileId, single.files[0].id);
  assert.equal(single.camera, 'Panasonic Fixture');
  assert.equal(single.capturedAt, '2026-12-01T10:20:30');
  assert.equal(single.pair, 'raw-only');
  assert.equal(photo('Pair.RW2').previewSource, 'jpeg');
  assert.equal(photo('Pair.RW2').pair, 'paired');
  assert.ok(!reads.some(r => r.file === 'Pair.RW2'), 'external JPEG takes priority');
  assert.equal(photo('Other.ARW').hasPreview, false);
  assert.equal(photo('Broken.rw2').hasPreview, false);
  assert.ok(!reads.some(r => r.n > 65536), 'no full RAW during scan');
  assert.deepEqual(Object.keys(result.previews[assetId]).sort(), ['fileId', 'source', 'token']);
  assert.ok(!JSON.stringify(result).includes('data:image'));
  const summary = await call('summarize', { filters: { pair: 'raw-only', groupBy: 'date' } });
  assert.equal(summary.cameras, 1);
  assert.ok(summary.groups.some(g => g.key === '2026-12-01'));
  const grid = await call('preview', { assetId, size: 'full', offset: 0, length: 123 }, { caller: 'agent' });
  assert.equal(grid.size, 'thumbnail');
  const thumb = readJpegMetadata(Buffer.from(grid.dataUrl.split(',')[1], 'base64'));
  assert.deepEqual([thumb.width, thumb.height, thumb.model], [320, 640, undefined]);
  const before = reads.length;
  await call('preview', { assetId, size: 'thumbnail' });
  assert.equal(reads.length, before);
  const full = await call('preview', { assetId, size: 'full', offset: 0, length: 123 });
  assert.ok(Buffer.from(full.dataUrl.split(',')[1], 'base64').equals(image));
  assert.deepEqual(reads.at(-1), { file: 'Single.RW2', pos: 4096, n: image.length });
  await assert.rejects(call('decodeRaw', { assetId }), { code: 'RAW_UNAVAILABLE' });
  await fs.writeFile(path.join(dir, 'Single.RW2'), 'replaced');
  await assert.rejects(call('preview', { assetId, size: 'thumbnail' }), { code: 'FILE_CHANGED' });
  await scan();
  await assert.rejects(call('preview', { assetId }), { code: 'STALE_SCOPE' });
});

await test('indexing extends only long JPEG headers, including previews embedded inside RW2', async t => {
  const { dir, scan, reads } = await setup(t, () => assert.fail('indexing must not develop RAW'));
  // APP2 before the EXIF block pushes capture time and frame dimensions past the short read.
  const segment = Buffer.alloc(24 * 1024);
  segment.set([0xff, 0xe2]);
  segment.writeUInt16BE(segment.length - 2, 2);
  const jpeg = Buffer.concat([image.subarray(0, 2), segment, image.subarray(2)]);
  const raw = Buffer.concat([rw2.subarray(0, 4096), jpeg, Buffer.alloc(4096)]);
  raw.writeUInt32LE(jpeg.length, 30);
  await fs.writeFile(path.join(dir, 'Long.JPG'), jpeg);
  await fs.writeFile(path.join(dir, 'Embedded.RW2'), raw);
  await fs.writeFile(path.join(dir, 'Short.JPG'), Buffer.concat([image, Buffer.alloc(300 * 1024)]));
  reads.length = 0;
  const { index } = await scan();
  for (const name of ['Long.JPG', 'Embedded.RW2', 'Short.JPG']) {
    const row = index.find(entry => entry.name === name);
    assert.equal(row.capturedAt, '2026-12-01T10:20:30');
    assert.equal(row.metadata.width, 1600);
  }
  const prefix = 16 * 1024;
  assert.deepEqual(reads.filter(r => r.file === 'Short.JPG').map(r => r.n), [prefix]);
  for (const [name, offset] of [['Long.JPG', 0], ['Embedded.RW2', 4096]]) {
    const ranges = reads.filter(r => r.file === name && r.n > 1024).map(r => [r.pos, r.n]);
    assert.deepEqual(ranges, [[offset, prefix], [offset + prefix, jpeg.length - prefix]]);
  }
});

await test('manual RAW decode is owner-only, single-flight, cancellable and never used to build the grid', async t => {
  const start = Promise.withResolvers();
  let calls = 0, running = 0, peak = 0;
  const { photo, call, dir } = await setup(t, async ({ read, signal }) => {
    ++calls;
    peak = Math.max(peak, ++running);
    try {
      const header = await read(0, 4);
      assert.deepEqual([...header], [0x49, 0x49, 0x55, 0]);
      if (calls === 1) {
        start.resolve();
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        signal.throwIfAborted();
      }
      return { bytes: image, width: 1600, height: 800 };
    } finally { --running; }
  });
  const { assetId } = photo('Single.RW2');
  assert.equal(photo('Single.RW2').canDecodeRaw, true);
  assert.equal(photo('File.JPG').canDecodeRaw, false);
  await call('preview', { assetId, size: 'thumbnail' });
  await call('preview', { assetId, size: 'full' });
  await assert.rejects(call('decodeRaw', { assetId }, { caller: 'agent' }), { code: 'FORBIDDEN' });
  await assert.rejects(call('decodeRaw', { assetId: photo('File.JPG').assetId, path: 'spoof.RW2' }), { code: 'RAW_UNAVAILABLE' });
  assert.equal(calls, 0);
  const controller = new AbortController();
  const first = call('decodeRaw', { assetId }, { ...user, signal: controller.signal });
  await start.promise;
  await assert.rejects(call('decodeRaw', { assetId: photo('Pair.RW2').assetId }), { code: 'RAW_BUSY' });
  controller.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  const second = call('decodeRaw', { assetId: photo('Pair.RW2').assetId });
  assert.equal((await second).source, 'raw');
  assert.equal(peak, 1);
  assert.equal(calls, 2);
  await fs.writeFile(path.join(dir, 'Pair.RW2'), 'changed');
  await assert.rejects(call('decodeRaw', { assetId: photo('Pair.RW2').assetId }), { code: 'FILE_CHANGED' });
});

await test('RAW requests are rejected immediately during decoding and shutdown, with no queued work', async t => {
  const started = Promise.withResolvers(), exited = Promise.withResolvers();
  let launches = 0;
  const { photo, call } = await setup(t, async ({ signal }) => {
    launches++;
    started.resolve(signal);
    await exited.promise;
    return { bytes: image, width: 1600, height: 800 };
  });
  const controller = new AbortController();
  const first = assert.rejects(call('decodeRaw', { assetId: photo('Single.RW2').assetId },
    { ...user, signal: controller.signal }), { name: 'AbortError' });
  const running = await started.promise;
  const other = () => call('decodeRaw', { assetId: photo('Pair.RW2').assetId });
  try {
    await assert.rejects(other(), { code: 'RAW_BUSY' });
    assert.equal(running.aborted, false, 'a second request cannot interrupt the first');
    controller.abort();
    assert.ok(running.aborted);
    await Promise.all(Array.from({ length: 100 }, () => assert.rejects(other(), { code: 'RAW_BUSY' })));
  } finally { exited.resolve(); }
  await first;
  await new Promise(setImmediate);
  assert.equal(launches, 1, 'nothing starts automatically after release');
  assert.equal((await other()).source, 'raw', 'the next explicit request is accepted');
  assert.equal(launches, 2);
});

await test('rescan cancels the single active RAW and close waits for the process to exit', async t => {
  const started = Promise.withResolvers(), exited = Promise.withResolvers();
  const { photo, call, scan, close } = await setup(t, async ({ signal }) => {
    started.resolve(signal);
    await exited.promise;
    signal.throwIfAborted();
  });
  const first = assert.rejects(call('decodeRaw', { assetId: photo('Single.RW2').assetId }), { name: 'AbortError' });
  const running = await started.promise;
  let closed = false, closing;
  try {
    await scan();
    assert.ok(running.aborted);
    closing = close().then(() => { closed = true; });
    await new Promise(setImmediate);
    assert.equal(closed, false);
  } finally { exited.resolve(); }
  await Promise.all([first, closing]);
  assert.equal(closed, true);
});

await test('RAW releases the slot and cancellation listener even on a decoder error', async t => {
  const { photo, call } = await setup(t, async () => { throw new Error('render failed'); });
  const controller = new AbortController();
  for (let i = 0; i < 3; i++) {
    await assert.rejects(call('decodeRaw', { assetId: photo('Single.RW2').assetId },
      { ...user, signal: controller.signal }), /render failed/);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  }
});

await test('RAW worker refuses oversized or cancelled requests before opening a process', async () => {
  await assert.rejects(decodeRaw({ size: RAW_FILE_LIMIT + 1, signal: new AbortController().signal }), { code: 'RAW_LIMIT' });
  await assert.rejects(decodeRaw({ size: 1500, signal: AbortSignal.abort() }), { name: 'AbortError' });
});
