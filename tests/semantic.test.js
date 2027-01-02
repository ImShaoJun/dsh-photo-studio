import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtempDisposable, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { createPhotoBackend } from '../src/host/backend.js';
import { openLibrary } from '../src/host/local-library.js';
import { createSemanticIndex } from '../src/host/semantic-index.js';
import { installModel } from '../src/host/clip-model.js';

async function fixture(t) {
  const root = path.resolve('.photograph-host-tests');
  await mkdir(root, { recursive: true });
  const tmp = await mkdtempDisposable(path.join(root, 'semantic-'));
  const tables = { library: {}, marks: {}, tasks: {}, reviews: {} };
  const store = { async loadAll() { return { tables }; }, async putRecord(name, key, value) { tables[name][key] = value; } };
  const library = await openLibrary(store, tmp.path);
  t.after(async () => { await library.close(); await tmp.remove(); });
  return { store, library, dir: tmp.path };
}
function album(count) {
  const index = Array.from({ length: count }, (_, i) => ({
    assetId: 'a' + i, files: [{ id: 'f' + i }], hasPreview: true, previewSource: 'jpeg', i,
  }));
  return { scanId: 'scan', key: 'dir', controller: new AbortController(), index,
    stats: new Map(index.map(row => [row.files[0].id, 'one'])),
    byAsset: new Map(index.map(row => [row.assetId, row])) };
}
const vector = i => Float32Array.from({ length: 512 }, (_, k) => k === 0 ? i : 0);
const runtime = { async stop() {}, async images(images) { return images.map(vector); }, async text() { return vector(1); } };
const fake = { runtime, models: { installed: async () => true }, read: async row => row.i, validate: async () => {} };
async function settled(service) {
  for (let i = 0; i < 500; i++) {
    const status = await service.status();
    if (['done', 'error'].includes(status.phase)) return status;
    await tick();
  }
  throw new Error('Index failed to complete.');
}

test('index ranks only the filtered scope, caps hits and re-encodes changed previews only', async t => {
  const { library } = await fixture(t);
  const reads = [];
  const service = createSemanticIndex({ ...fake, library, read: async row => { reads.push(row.i); return row.i; } });
  t.after(() => service.close());
  const data = album(43);
  data.index[0].hasPreview = false;
  service.start(data);
  const state = await settled(service);
  assert.equal(state.indexed, 42);
  assert.equal(state.skipped, 1);
  assert.equal(state.enabled, true);
  assert.equal(reads.length, 42);
  const search = ids => service.search(data, { query: '海边', assetIds: ids }, new AbortController().signal);
  const byImage = (referenceId, assetIds) => service.search(data, { referenceId, assetIds }, new AbortController().signal);
  const similar = await byImage('a2', ['a2', 'a1', 'a3']);
  assert.deepEqual(similar.ids, ['a3', 'a1']);
  await assert.rejects(byImage('a2', ['a1', 'a3']), { code: 'NO_REFERENCE' });
  await assert.rejects(byImage('a0', ['a0', 'a3']), { code: 'NO_REFERENCE' });
  const full = await search([...data.byAsset.keys()]);
  assert.equal(full.ids.length, 36);
  assert.equal(full.ids[0], 'a42');
  assert.deepEqual(await search(['a7', 'a9', 'a0']), { ids: ['a9', 'a7'], compared: 2, partial: false });
  assert.deepEqual((await search([])).ids, []);
  await assert.rejects(search(['outside']));
  reads.length = 0;
  data.stats.set('f3', 'two');
  service.start(data);
  await settled(service);
  assert.deepEqual(reads, [3]);
  await service.action({ op: 'disable' });
  await assert.rejects(search(['a3']));
  assert.equal((await service.status()).cached, 43);
  await service.action({ op: 'enable' });
  assert.equal((await settled(service)).indexed, 42);
  library.writeNote('note', ['retained']);
  await service.action({ op: 'clear' });
  assert.equal(library.vectorCount(), 0);
  assert.deepEqual(library.readNote('note'), ['retained']);
  await service.action({ op: 'resume' });
  await settled(service);
  await library.update({ clearNotes: true });
  assert.equal(library.vectorCount(), 42);
});

test('in-flight embeddings are discarded on folder changes, pause, clear and disable', async t => {
  const { library } = await fixture(t);
  let pending;
  const service = createSemanticIndex({ ...fake, library, runtime: { ...runtime,
    images(items) { return new Promise(resolve => { pending = () => resolve(items.map(vector)); }); },
  } });
  t.after(() => service.close());
  for (const op of ['switch', 'pause', 'clear', 'disable']) {
    pending = null;
    const data = album(4);
    service.start(data);
    for (let i = 0; i < 20 && !pending; i++) await tick();
    assert.ok(pending);
    if (op === 'switch') { data.controller.abort(); service.start(album(0)); }
    else await service.action({ op });
    pending();
    await tick();
    assert.equal(library.vectorCount(), 0);
    assert.equal((await service.status()).indexed, 0);
  }
});

test('model and search RPCs are owner-only; opt-out persists and never grants access', async t => {
  const { store, library, dir } = await fixture(t);
  const host = createPhotoBackend({ library, store });
  t.after(() => host.close());
  for (const method of ['semanticAction', 'semanticSearch', 'semanticStatus']) {
    await assert.rejects(host.dispatch({ method }), { code: 'FORBIDDEN' });
  }
  const call = args => host.dispatch(args, { caller: 'user' });
  assert.equal((await call({ method: 'semanticStatus' })).installed, false);
  await assert.rejects(call({ method: 'semanticSearch', scanId: 'old' }), { code: 'STALE_SCOPE' });
  await assert.rejects(call({ method: 'semanticAction', op: 'import', source: '../bad' }), { code: 'INVALID_PATH' });
  await call({ method: 'semanticAction', op: 'disable' });
  await assert.rejects(call({ method: 'semanticAction', op: 'download' }));
  await host.close();
  const restored = await openLibrary(store, dir);
  assert.equal(restored.settings().semanticEnabled, false);
  await restored.close();
});

test('failed model import leaves no partial files and never writes to the source directory', async t => {
  const { library, dir } = await fixture(t);
  const source = path.join(dir, '模型');
  await mkdir(source);
  await writeFile(path.join(source, 'cn_clip_vision.onnx'), 'incomplete');
  await assert.rejects(installModel(library.modelDir, source, new AbortController().signal, () => {}));
  assert.deepEqual(await readdir(library.modelDir), []);
  assert.deepEqual(await readdir(source), ['cn_clip_vision.onnx']);
});

test('index failure does not block browsing, cache opt-out prevents processing, cancellation stops installation', async t => {
  const { library } = await fixture(t);
  const service = createSemanticIndex({ ...fake, library, models: { installed: async () => true,
    installModel(dir, source, signal) {
      return new Promise((_, reject) => {
        signal.throwIfAborted();
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  }, runtime: { ...runtime, images: async () => { throw new Error('Simulated model error'); } } });
  t.after(() => service.close());
  service.start(album(2));
  assert.equal((await settled(service)).issue, 'index');
  assert.equal((await service.action({ op: 'download' })).transfer.type, 'download');
  assert.equal((await service.action({ op: 'cancel' })).transfer, null);
  await library.update({ cache: false });
  service.start(album(2));
  assert.equal((await service.status()).phase, 'idle');
});
