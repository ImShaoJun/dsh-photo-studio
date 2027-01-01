import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createPhotoBackend, LIMITS } from '../src/host/backend.js';
import { createRpcHandler } from '../src/host/transport.js';

// Fixtures remain inside the workspace; never touch D:\\Pictures.
const root = path.resolve('.photograph-host-tests');
await fs.mkdir(root, { recursive: true });
const fixture = await fs.mkdtemp(path.join(root, 'fixture-'));
const selected = path.join(fixture, 'selected'); await fs.mkdir(selected);
await fs.writeFile(path.join(selected, 'Original.CR3'), 'raw');
await fs.writeFile(path.join(selected, 'Original.JPG'), Buffer.from([255,216,255,217]));
await fs.writeFile(path.join(selected, 'Original.XMP'), 'sidecar');
await fs.writeFile(path.join(selected, 'Original.PSD'), 'psd');
await fs.writeFile(path.join(selected, 'Other.jpg'), 'not-jpeg');
const table = {}; const store = { async loadAll() { return { tables: { marks: structuredClone(table) } }; }, async putRecord(_t, key, value) { table[key] = structuredClone(value); } };
const backend = createPhotoBackend({ store, allowRoot: fixture, paths: path });
const user = { caller: 'user' };
await test('POSIX host accepts owner-selected volumes and preserves case-sensitive identities', async t => {
  const dir = '/Volumes/SD Card/夏日';
  const names = ['Beach.CR3', 'Beach.JPG', 'beach.CR3', 'Beach.CR3.XMP', '._Beach.JPG'];
  // Exercise the actual header and thumbnail decoders on every operating system.
  const jpeg = new URL('../src/client/sample-atlas.jpg', import.meta.url);
  const opened = [];
  const io = {
    async opendir(folder) {
      assert.equal(folder, dir);
      return { async *[Symbol.asyncIterator]() { for (const name of names) yield { name }; }, async close() {} };
    },
    async realpath(file) { return file; },
    async open(file, mode) {
      opened.push([file, mode]);
      return fs.open(jpeg, mode);
    },
    async lstat(file) {
      if (file === dir + '/Beach.JPG') return fs.lstat(jpeg);
      const photo = names.includes(path.posix.basename(file));
      return { isFile: () => photo, isDirectory: () => !photo, isSymbolicLink: () => file === '/Volumes/alias',
        nlink: 1, dev: 1, ino: file, size: 5, mtimeMs: 1, ctimeMs: 1 };
    },
  };
  const host = createPhotoBackend({ store, paths: path.posix, io, art: null, rawDecoder: null });
  t.after(() => host.close());
  const scan = path => host.dispatch({ method: 'scan', confirmed: true, path }, user);
  await assert.rejects(scan('/'), { code: 'OUTSIDE_SCOPE' });
  for (const invalid of ['../a', '/Volumes/../etc', '//remote/photos', 'C:\\Pictures']) {
    await assert.rejects(scan(invalid), { code: 'INVALID_PATH' });
  }
  await assert.rejects(scan('/Volumes/alias/photos'), { code: 'UNSAFE_DIRECTORY' });
  const result = await scan(dir);
  assert.equal(result.index.filter(item => item.pair === 'paired').length, 1);
  assert.equal(result.index.filter(item => item.pair === 'raw-only').length, 1);
  assert.equal(new Set(result.catalog.files.map(f => f.id)).size, 4);
  const paired = result.index.find(item => item.pair === 'paired');
  const preview = await host.dispatch({ method: 'preview', scanId: result.scanId, assetId: paired.assetId, size: 'thumbnail' }, user);
  assert.ok(preview.dataUrl.startsWith('data:image/jpeg;base64,'));
  assert.equal(preview.size, 'thumbnail');
  assert.ok(opened.length >= 2);
  assert.ok(opened.every(([file, mode]) => file === dir + '/Beach.JPG' && mode === 'r'));
  await assert.rejects(host.dispatch({ method: 'scan', path: dir.toLowerCase() }), { code: 'USER_CONSENT_REQUIRED' });
});
try {
  await test('agent cannot grant scope even when claiming confirmation', async () => {
    await assert.rejects(backend.dispatch({ method: 'scan', path: selected, confirmed: true }), { code: 'USER_CONSENT_REQUIRED' });
    assert.equal((await backend.dispatch({ method: 'status' })).approved, false);
  });
  await test('RPC requires the active authenticated owner peer supplied by DSH', async () => {
    let called = false;
    const handler = createRpcHandler({ dispatch() { called = true; } });
    for (const peer of [undefined, { principal: { kind: 'api' }, signal: new AbortController().signal },
      { principal: { kind: 'owner' } }, { principal: { kind: 'owner' }, signal: AbortSignal.abort() }]) {
      assert.equal((await handler('photograph.dispatch', { method: 'scan', confirmed: true }, undefined, peer)).error.code, 'FORBIDDEN');
    }
    assert.equal(called, false);
  });
  await test('disconnecting the authenticated peer cancels an active photo request', async () => {
    const session = new AbortController();
    const handler = createRpcHandler({ async dispatch(_, { caller, signal }) {
      assert.equal(caller, 'user');
      session.abort();
      signal.throwIfAborted();
    } });
    const result = await handler('photograph.dispatch', {}, new AbortController().signal,
      { principal: { kind: 'owner' }, signal: session.signal });
    assert.equal(result.error.code, 'CANCELLED');
  });
  await test('explicit preview cancellation is bound to the same owner, photo, scan and active request', async () => {
    const owner = { principal: { kind: 'owner' }, signal: new AbortController().signal };
    const requests = [];
    const handler = createRpcHandler({ async dispatch(args, { signal }) {
      const finish = Promise.withResolvers();
      requests.push({ args, signal, finish });
      await finish.promise;
      signal.throwIfAborted();
      return 'done';
    } });
    const call = (args, peer = owner) => handler('photograph.dispatch', args, undefined, peer);
    const preview = { method: 'photoEditImage', scanId: 's', assetId: 'a', engine: 'art-camera', previewId: 'p1' };
    const cancel = { ...preview, method: 'cancelEditPreview' };
    const first = call(preview);
    await call(cancel, { principal: { kind: 'owner' }, signal: new AbortController().signal });
    for (const change of [{ scanId: 'x' }, { assetId: 'x' }, { previewId: 'x' }]) await call({ ...cancel, ...change });
    assert.equal(requests[0].signal.aborted, false);
    await call(cancel);
    assert.equal(requests[0].signal.aborted, true);
    requests[0].finish.resolve();
    assert.equal((await first).error.code, 'CANCELLED');
    for (const action of [{ exportCopy: true }, { method: 'savePhotoEdit' }, { method: 'askPhoto' }]) {
      const pending = call({ ...preview, ...action });
      await call(cancel);
      const current = requests.at(-1);
      assert.equal(current.signal.aborted, false);
      current.finish.resolve();
      assert.equal((await pending).value, 'done');
    }
    assert.equal(requests.length, 4);
  });
  await test('path validation refuses root, traversal, outside paths and UNC before IO', async () => {
    for (const p of [fixture, path.join(fixture, '..', 'outside'), `${selected}${path.sep}..${path.sep}selected`, '\\\\server\\share']) await assert.rejects(backend.dispatch({ method: 'scan', path: p, confirmed: true }, user));
  });
  await test('workbench scan keeps all photos and file associations without the duplicate catalog or tokens', async () => {
    const view = await backend.dispatch({ method: 'scan', path: selected, confirmed: true, view: 'workbench' }, user);
    const full = await backend.dispatch({ method: 'scan', path: selected });
    assert.equal(view.scanId, full.scanId);
    assert.deepEqual(view.index, full.index);
    assert.deepEqual(view.relations, full.catalog.relations);
    assert.deepEqual(view.index.flatMap(row => row.files.map(file => file.name)).sort(),
      full.catalog.files.map(file => file.name).sort());
    assert.equal('catalog' in view || 'previews' in view, false);
    assert.ok(Object.keys(full.previews).length > 0);
    assert.ok(JSON.stringify(view).length < JSON.stringify(full).length);
  });
  const result = await backend.dispatch({ method: 'scan', path: selected, confirmed: true }, user);
  await test('scan groups originals, conserves physical files, no simulated preview and stable identity', async () => {
    assert.equal(result.catalog.source, 'real'); assert.equal(result.catalog.files.length, 5); assert.equal(result.catalog.assets.length, 4);
    assert.equal(result.truncated, false); assert.equal(result.enumerated, 5);
    assert.ok(result.catalog.files.some(f => f.name === 'Original.JPG'));
    assert.equal(JSON.stringify(result).includes('data:image'), false);
    const again = await backend.dispatch({ method: 'scan', path: selected });
    assert.deepEqual(again.catalog.assets.map(a => a.id), result.catalog.assets.map(a => a.id));
    assert.equal(again.scanId, result.scanId, 'Agent scan must not invalidate live UI scope');
  });
  await test('picker rejects non-photo folders without revoking the active scan, preview or task', async () => {
    const empty = path.join(fixture, 'empty'), nested = path.join(fixture, 'nested'), related = path.join(fixture, 'related');
    await fs.mkdir(empty);
    await fs.mkdir(path.join(nested, 'shoot'), { recursive: true });
    await fs.writeFile(path.join(nested, 'shoot', 'Frame.RW2'), 'raw');
    await fs.mkdir(related);
    await fs.writeFile(path.join(related, 'Frame.XMP'), 'sidecar');
    await fs.writeFile(path.join(related, 'Frame.PSD'), 'derivative');
    const taskStore = { async loadAll() { return { tables: { tasks: {} } }; }, async putRecord() {} };
    const picker = createPhotoBackend({ store, taskStore, allowRoot: fixture, paths: path });
    const choose = dir => ({ method: 'scan', path: dir, confirmed: true, requirePhotos: true });
    try {
      await assert.rejects(picker.dispatch(choose(empty)), { code: 'USER_CONSENT_REQUIRED' });
      await assert.rejects(picker.dispatch(choose(empty), user), { code: 'EMPTY_DIRECTORY' });
      assert.equal((await picker.dispatch({ method: 'status' })).approved, false);
      const { scanId, index, previews } = await picker.dispatch(choose(selected), user);
      const { token } = previews[index.find(item => item.pair === 'paired').assetId];
      const { task } = await picker.dispatch({ method: 'createTask', scanId, name: 'Cover', count: 1 }, user);
      for (const dir of [empty, nested, related]) {
        await assert.rejects(picker.dispatch(choose(dir), user), { code: 'EMPTY_DIRECTORY' });
        const status = await picker.dispatch({ method: 'status' });
        assert.equal(status.scanId, scanId);
        assert.equal(status.busy, false);
        assert.equal((await picker.dispatch({ method: 'preview', scanId, token }, user)).size, 'full');
        assert.deepEqual((await picker.dispatch({ method: 'listTasks', scanId }, user)).tasks, [task]);
      }
      const raw = await picker.dispatch(choose(path.join(nested, 'shoot')), user);
      assert.equal(raw.index[0].pair, 'raw-only', 'no JPEG required');
      const legacy = await picker.dispatch({ method: 'scan', path: empty, confirmed: true }, user);
      assert.deepEqual(legacy.index, [], 'legacy callers can still scan an empty folder');
    } finally { await picker.close(); }
  });
  const state = await backend.dispatch({ method: 'status' }); const scanId = state.scanId;
  const current = await backend.dispatch({ method: 'scan', path: selected, confirmed: true }, user);
  await test('old scan tokens expire and JPEG previews are bounded and checked', async () => {
    const info = Object.values(current.previews).find(p => current.catalog.files.find(f => f.id === p.fileId).name === 'Original.JPG');
    await assert.rejects(backend.dispatch({ method: 'preview', scanId, token: info.token }), { code: 'STALE_SCOPE' });
    const value = await backend.dispatch({ method: 'preview', scanId: current.scanId, token: info.token }, user); assert.ok(value.dataUrl.startsWith('data:image/jpeg;base64,'));
    const bad = Object.values(current.previews).find(p => current.catalog.files.find(f => f.id === p.fileId).name === 'Other.jpg');
    await assert.rejects(backend.dispatch({ method: 'preview', scanId: current.scanId, token: bad.token }), { code: 'INVALID_JPEG' });
    await fs.writeFile(path.join(selected, 'Original.JPG'), 'changed');
    await assert.rejects(backend.dispatch({ method: 'preview', scanId: current.scanId, token: info.token }), { code: 'FILE_CHANGED' });
  });
  await test('marks persist independently, validate IDs and serialize updates', async () => {
    const id = current.catalog.assets[0].id;
    await assert.rejects(backend.dispatch({ method: 'setMarks', scanId: current.scanId, updates: [{ assetId: id, mark: 'keep' }] }), { code: 'FORBIDDEN' });
    await backend.dispatch({ method: 'setMarks', scanId: current.scanId, updates: [{ assetId: id, mark: 'keep' }] }, user);
    assert.equal((await backend.dispatch({ method: 'getMarks', scanId: current.scanId })).marks[id], 'keep');
    await assert.rejects(backend.dispatch({ method: 'setMarks', scanId: current.scanId, updates: [{ assetId: '../evil', mark: 'keep' }] }, user), { code: 'INVALID_MARKS' });
    const next = createPhotoBackend({ store, allowRoot: fixture, paths: path }); const rescanned = await next.dispatch({ method: 'scan', path: selected, confirmed: true }, user); assert.equal(rescanned.marks[id], 'keep'); await next.close();
    assert.equal(await fs.readFile(path.join(selected, 'Original.XMP'), 'utf8'), 'sidecar');
  });
  await test('cancellation fails before IO or scope change', async () => {
    const controller = new AbortController(); controller.abort();
    await assert.rejects(backend.dispatch({ method: 'scan', path: selected, confirmed: true }, { caller: 'user', signal: controller.signal }), { name: 'AbortError' });
  });
  await test('abort while loading marks prevents persistent writes', async () => {
    const originalLoad = store.loadAll, originalPut = store.putRecord;
    const controller = new AbortController(); let writes = 0;
    store.loadAll = async () => { const value = await originalLoad(); controller.abort(); return value; };
    store.putRecord = async () => { writes++; };
    try {
      await assert.rejects(backend.dispatch({ method: 'setMarks', scanId: current.scanId, updates: [{ assetId: current.catalog.assets[0].id, mark: 'reject' }] }, { caller: 'user', signal: controller.signal }), { name: 'AbortError' });
      assert.equal(writes, 0);
    } finally { store.loadAll = originalLoad; store.putRecord = originalPut; }
  });
  // Descending synthetic RAW names ensure directory order does not affect the index.
  function largeAlbum(t, count) {
    const directory = path.join(fixture, 'large');
    const names = Array.from({ length: count }, (_, i) => 'P' + String(i + 1).padStart(4, '0') + '.CR3');
    const io = {
      async lstat(file) {
        const photo = path.dirname(file) === directory;
        return { isFile: () => photo, isDirectory: () => !photo, isSymbolicLink: () => false,
          nlink: 1, dev: 1, ino: file, size: 20_000_000, mtimeMs: 1, ctimeMs: 1 };
      },
      async realpath(file) { return file; },
      async opendir(dir) {
        assert.equal(dir, directory);
        return {
          async *[Symbol.asyncIterator]() {
            for (let i = 0; i < 1001; i++) yield { name: i + '.txt' };
            for (let i = count - 1; i >= 0; i--) yield { name: names[i] };
          },
          async close() {},
        };
      },
    };
    const tables = { marks: {}, reviews: {}, tasks: {} };
    const picker = createPhotoBackend({
      allowRoot: fixture, paths: path, io, rawDecoder: null,
      store: {
        async loadAll() { return { tables }; },
        async putRecord(table, key, value) { tables[table][key] = structuredClone(value); },
      },
      async analyzePhotos({ rows, readPreview, onProgress }) {
        assert.equal(readPreview, undefined);
        assert.deepEqual(rows.map(row => row.name), names);
        const { scanId } = await picker.dispatch({ method: 'status' }, user);
        const progress = { stage: 'initial', batch: 2, batches: 17 };
        onProgress(progress);
        assert.deepEqual(await picker.dispatch({ method: 'aiProgress', scanId }, user), { progress });
        assert.deepEqual(await picker.dispatch({ method: 'aiProgress', scanId, taskId: 'another' }, user), { progress: null });
        await assert.rejects(picker.dispatch({ method: 'aiProgress', scanId }), { code: 'FORBIDDEN' });
        return { items: [{ assetId: rows.at(-1).assetId, reason: 'Last frame' }], inspected: 0, summary: 'Offline', model: 'fixture' };
      },
    });
    t.after(() => picker.close());
    const scan = () => picker.dispatch({ method: 'scan', path: directory, confirmed: true, requirePhotos: true }, user);
    return { picker, scan, names, directory };
  }
  for (const count of [1403, 2000, 2001]) {
    await test('picker scans all ' + count + ' supported files in filename order', async t => {
      const { scan, names } = largeAlbum(t, count);
      const result = await scan();
      assert.equal(result.enumerated, 1001 + count);
      assert.equal(result.skipped, 1001);
      assert.equal(result.supportedCount, count);
      assert.equal(result.truncated, false);
      assert.deepEqual(result.catalog.files.map(file => file.name), names);
      assert.equal(result.index.length, count);
    });
  }
  await test('only the owner can preview indexed rows before commit, including pairs at a page boundary', async t => {
    const dir = path.join(fixture, 'stream');
    await fs.mkdir(dir);
    for (let i = 1; i < LIMITS.pageSize; ++i) await fs.writeFile(path.join(dir, 'A' + i + '.CR3'), 'raw');
    const jpeg = Buffer.from([255,216,255,217]);
    await fs.writeFile(path.join(dir, 'Lighthouse.JPG'), jpeg);
    await fs.writeFile(path.join(dir, 'Lighthouse.RW2'), 'raw');
    await fs.writeFile(path.join(dir, 'Lighthouse.XMP'), 'sidecar');
    await fs.writeFile(path.join(dir, 'Z.JPG'), jpeg);
    const host = createPhotoBackend({ store, allowRoot: fixture });
    t.after(() => host.close());
    const begin = () => host.dispatch({ method: 'scan', path: dir, confirmed: true, batched: true, view: 'workbench' }, user);
    const page = await begin();
    assert.equal(page.loadedPhotos, LIMITS.pageSize);
    assert.equal(page.totalPhotos, LIMITS.pageSize + 1);
    assert.equal(page.index.at(-1).pair, 'paired');
    const request = { method: 'preview', scanId: page.scanId, assetId: page.index.at(-1).assetId, size: 'full' };
    assert.equal((await host.dispatch(request, user)).dataUrl, 'data:image/jpeg;base64,' + jpeg.toString('base64'));
    await assert.rejects(host.dispatch(request), { code: 'STALE_SCOPE' });
    await assert.rejects(host.dispatch({ ...request, assetId: 'not-loaded' }, user), { code: 'UNKNOWN_PREVIEW' });
    await assert.rejects(host.dispatch({ method: 'query', scanId: page.scanId }, user), { code: 'STALE_SCOPE' });
    await host.dispatch({ method: 'cancelScan', scanId: page.scanId }, user);
    await assert.rejects(host.dispatch(request, user), { code: 'STALE_SCOPE' });
    const retry = await begin();
    const end = await host.dispatch({ method: 'scanNext', scanId: retry.scanId, offset: retry.nextOffset }, user);
    assert.equal(end.nextOffset, null);
    assert.deepEqual(end.relations[0].assetIds, [request.assetId]);
    assert.equal((await host.dispatch({ method: 'summarize', scanId: retry.scanId })).total, end.totalPhotos);
    assert.equal((await host.dispatch({ method: 'query', scanId: retry.scanId, filters: { pair: 'related' } })).total, 1);
    assert.equal((await host.dispatch({ ...request, scanId: retry.scanId }, user)).size, 'full');
  });
  await test('paged scans are complete, owner-only, cancellable and atomic', async t => {
    const { picker, scan, names, directory } = largeAlbum(t, 4101);
    const old = await scan();
    const send = args => picker.dispatch(args, user);
    const begin = () => send({ method: 'scan', path: directory, confirmed: true, batched: true, view: 'workbench' });
    const first = await begin();
    const next = { method: 'scanNext', scanId: first.scanId, offset: first.nextOffset };
    await assert.rejects(picker.dispatch(next), { code: 'FORBIDDEN' });
    await assert.rejects(send({ ...next, offset: 0 }), { code: 'STALE_SCOPE' });
    await send({ method: 'cancelScan', scanId: first.scanId });
    await assert.rejects(send(next), { code: 'STALE_SCOPE' });
    const seen = [];
    let page = await begin();
    while (true) {
      assert.ok(page.index.length > 0 && page.index.length <= LIMITS.pageSize);
      seen.push(...page.index.map(row => row.name));
      assert.equal(page.loadedPhotos, seen.length);
      assert.equal(page.totalPhotos, names.length);
      if (page.nextOffset == null) break;
      assert.equal((await send({ method: 'status' })).scanId, old.scanId);
      page = await send({ method: 'scanNext', scanId: page.scanId, offset: page.nextOffset });
    }
    assert.deepEqual(seen, names);
    assert.equal((await send({ method: 'status' })).scanId, page.scanId);
    assert.equal((await send({ method: 'summarize', scanId: page.scanId })).total, names.length);
  });
  await test('query, batch marking, AI review and task selection reach beyond the 2,000th photo', async t => {
    const { picker, scan } = largeAlbum(t, 2509);
    const { scanId, index } = await scan();
    const call = (method, args) => picker.dispatch({ method, scanId, ...args }, user);
    const assetIds = index.map(row => row.assetId);
    const updates = assetIds.map(assetId => ({ assetId, mark: 'candidate' }));
    await call('setMarks', { updates });
    const page = await call('query', { filters: { mark: 'candidate' }, offset: 2508 });
    assert.equal(page.total, 2509);
    assert.equal(page.nextOffset, null);
    assert.equal(page.items[0].name, 'P2509.CR3');
    const last = page.items[0].assetId;
    const report = await call('analyze', { request: 'Last frame', reviewMode: 'full', assetIds, withImages: false });
    assert.deepEqual(await call('aiProgress'), { progress: null });
    assert.equal(report.count, 2509);
    assert.equal(report.review.items[0].assetId, last);
    const { task } = await call('createTask', { assetIds, name: 'Cover', count: 1 });
    assert.deepEqual(task.assetIds, assetIds);
    const saved = await call('saveTaskSelection', { taskId: task.id, revision: task.revision, assetIds: [last] });
    assert.equal(saved.task.versions[0].items[0].name, 'P2509.CR3');
    await assert.rejects(call('setMarks', { updates: [...updates, updates[0]] }), { code: 'INVALID_MARKS' });
    await assert.rejects(call('analyze', { request: 'Too many', assetIds: [...assetIds, 'extra'] }), { code: 'INVALID_REQUEST' });
  });
  await test('symbolic link directory and files are refused', async t => {
    const link = path.join(fixture, 'linked');
    try { await fs.symlink(selected, link, process.platform === 'win32' ? 'junction' : 'dir'); } catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) { t.skip('OS denies fixture symlink creation'); return; } throw error; }
    await assert.rejects(backend.dispatch({ method: 'scan', path: link, confirmed: true }, user), { code: 'UNSAFE_DIRECTORY' });
  });
} finally {
  await backend.close();
  // Deliberately no recursive cleanup in executable tests; isolated fixture path is reported for review.
  console.log('Workspace-only fixtures:', fixture);
}
