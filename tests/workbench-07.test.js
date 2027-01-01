import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { createPhotoBackend } from '../src/host/backend.js';
import { openLibrary } from '../src/host/local-library.js';
import { modelStatus } from '../src/host/analysis.js';
import { groupShoot } from '../src/shared/grouping.js';
import { replacementRange, taskVersion } from '../src/shared/tasks.js';
import { selectionManifest } from '../src/shared/manifest.js';

const owner = { caller: 'user' };
function memory() {
  const tables = { library: {}, tasks: {}, marks: {}, reviews: {} };
  return { async loadAll() { return { tables: structuredClone(tables) }; },
    async putRecord(table, key, value) { tables[table][key] = structuredClone(value); } };
}

test('editing preferences survive a restart in one profile, separate from selection and thumbnail retention', async t => {
  const base = path.resolve('.photograph-host-tests');
  const store = memory();
  const open = async () => createPhotoBackend({ store, library: await openLibrary(store, base), paths: path });
  let host = await open();
  t.after(() => host.close());
  const settings = update => host.dispatch({ method: 'librarySettings', update }, owner);
  const initial = await settings();
  assert.equal(initial.editPreferences.enabled, false);
  const editPreferences = { enabled: true, presets: ['camera', 'highlights'], note: '自然色彩' };
  await assert.rejects(host.dispatch({ method: 'librarySettings', update: { editPreferences } }), { code: 'FORBIDDEN' });
  await settings({ preference: '选片看表情' });
  await settings({ editPreferences: { ...editPreferences, presets: ['camera', 'camera', 'invalid', 'highlights'], note: '  自然色彩  ' } });
  await host.close();
  host = await open();
  const restored = await settings();
  assert.deepEqual(restored.editPreferences, editPreferences);
  assert.equal(restored.preference, '选片看表情');
  assert.deepEqual((await settings({ cache: false })).editPreferences, editPreferences);
  assert.equal((await settings({ editPreferences: { enabled: false, note: 'a'.repeat(900) } })).editPreferences.note.length, 480);
  assert.equal((await settings({ editPreferences: null })).preference, '选片看表情');
  assert.deepEqual((await settings()).editPreferences, initial.editPreferences);
});

test('workspace shows only recent local tasks without reauthorizing or reading photos, and clearing history retains work', async t => {
  const root = path.resolve('.photograph-host-tests');
  await fs.mkdir(root, { recursive: true });
  const base = await fs.mkdtemp(path.join(root, 'recent-'));
  const store = memory();
  let reads = 0;
  const open = async () => createPhotoBackend({ store, library: await openLibrary(store, base), paths: path,
    io: { ...fs, open(...args) { reads++; return fs.open(...args); } } });
  let host = await open();
  t.after(() => host.close());
  const send = args => host.dispatch(args, owner);
  const settings = { method: 'librarySettings', overview: true };
  const jpg = await sharp({ create: { width: 48, height: 48, channels: 3, background: '#768599' } }).jpeg().toBuffer();
  const projects = [];
  for (let i = 0; i < 6; i++) {
    const folder = path.join(base, 'Shoot' + i);
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder, 'private.jpg'), jpg);
    const { scanId, index } = await send({ method: 'scan', path: folder, confirmed: true });
    const assetId = index[0].assetId;
    const create = name => send({ method: 'createTask', scanId, name, count: 1, goal: 'hidden creative brief' });
    let { task } = await create('Project ' + i);
    projects.push(task.id);
    if (i === 5) {
      await create('Other goal');
      task = (await send({ method: 'saveTaskSelection', scanId, taskId: task.id,
        revision: task.revision, assetIds: [assetId] })).task;
      await send({ method: 'savePhotoEdit', scanId, taskId: task.id, assetId, versionId: task.currentId,
        revision: task.revision, engine: 'quick', settings: { exposure: 1 } });
    }
  }
  await host.close();
  host = await open();
  const count = reads;
  await assert.rejects(host.dispatch(settings), { code: 'FORBIDDEN' });
  const overview = await send(settings);
  assert.equal(overview.recent.length, 5);
  assert.equal(overview.projects.length, 6);
  assert.equal(overview.projects.some(p => p.id === projects[0]), false);
  const edit = overview.projects.find(p => p.id === projects[5]);
  assert.equal(edit.folder, 0);
  assert.ok(edit.saved && edit.edit && edit.picks === 1 && edit.version === 1);
  assert.equal(overview.projects.filter(p => p.folder === 0).length, 2);
  assert.doesNotMatch(JSON.stringify(overview.projects), /private.jpg|hidden creative brief|assetId|signature|photoEdits|exposure|albumKey|scanId|sample-share/);
  assert.equal((await host.dispatch({ method: 'status' })).approved, false);
  assert.equal(reads, count);
  assert.deepEqual((await send({ ...settings, update: { forget: true } })).recent, []);
  assert.deepEqual((await send(settings)).projects, []);
  const { scanId } = await send({ method: 'scan', path: overview.recent[0].path, confirmed: true });
  const restored = (await send({ method: 'listTasks', scanId })).tasks;
  assert.equal(restored.length, 2);
  assert.ok(restored.find(p => p.id === edit.id).photoEdits);
});

test('real folder with a different drive, restart, cache hit, invalidation, clearing and owner-only access', async t => {
  const root = path.resolve('.photograph-host-tests');
  await fs.mkdir(root, { recursive: true });
  const folder = await fs.mkdtemp(path.join(root, 'photos-'));
  const base = await fs.mkdtemp(path.join(root, 'cache-'));
  const file = path.join(folder, 'coast.jpg');
  const image = color => sharp({ create: { width: 70, height: 40, channels: 3, background: color } }).jpeg().toBuffer();
  await fs.writeFile(file, await image('blue'));
  const store = memory();
  let opens = 0;
  async function start() {
    const library = await openLibrary(store, base);
    assert.ok(library.settings().available);
    return createPhotoBackend({ store, library, paths: path, io: { ...fs, open: (...args) => { opens++; return fs.open(...args); } } });
  }
  let host = await start();
  t.after(() => host.close());
  const scan = async () => host.dispatch({ method: 'scan', path: folder, confirmed: true }, owner);
  const preview = s => host.dispatch({ method: 'preview', scanId: s.scanId, size: 'thumbnail', assetId: s.index[0].assetId }, owner);
  const compare = s => host.dispatch({ method: 'groupFeatures', scanId: s.scanId, assetIds: [s.index[0].assetId] }, owner);
  for (const method of ['modelStatus', 'librarySettings', 'groupFeatures']) {
    await assert.rejects(host.dispatch({ method, update: { clear: true } }), { code: 'FORBIDDEN' });
  }
  await host.dispatch({ method: 'librarySettings', update: { preference: '   自然抓拍 ' } }, owner);
  const first = await scan();
  const initial = await preview(first);
  const features = await compare(first);
  assert.equal(features.features[0].values.length, 304);
  assert.equal(opens, 2);
  await host.close();
  host = await start();
  const config = await host.dispatch({ method: 'librarySettings' }, owner);
  assert.equal(config.preference, '自然抓拍');
  assert.equal(config.recent[0].path, folder);
  assert.equal((await host.dispatch({ method: 'status' })).approved, false);
  await assert.rejects(host.dispatch({ method: 'scan', path: folder, confirmed: true }), { code: 'USER_CONSENT_REQUIRED' });
  const second = await scan();
  assert.equal(second.reused, 1);
  assert.notEqual(second.scanId, first.scanId);
  assert.deepEqual(await preview(second), initial);
  assert.deepEqual(await compare(second), features);
  assert.equal(opens, 2, 'reopen stat checks need no reads of image bytes');
  await fs.writeFile(file, await image('red'));
  await fs.utimes(file, new Date(), new Date(Date.now() + 5000));
  await assert.rejects(preview(second), { code: 'FILE_CHANGED' });
  const third = await scan();
  assert.equal(third.reused, 0);
  assert.notEqual((await preview(third)).dataUrl, initial.dataUrl);
  const cleared = await host.dispatch({ method: 'librarySettings', update: { clear: true, forget: true, preference: '' } }, owner);
  assert.deepEqual(cleared.recent, []);
  assert.equal(cleared.preference, '');
  assert.equal((await scan()).reused, 0);
  await host.dispatch({ method: 'librarySettings', update: { cache: false } }, owner);
  assert.equal((await scan()).reused, 0);
  assert.equal((await scan()).reused, 0);
});

test('smart groups partition the input, favor human marks, and do not merge missing metadata as bursts', () => {
  const rows = [0, 1, 2, 8, 70, null].map((second, i) => ({
    assetId: String(i), camera: i === 2 ? 'B' : 'A', capturedAt: second == null ? null : new Date(second * 1000).toISOString(),
  }));
  const features = new Map(rows.map(({ assetId }, i) => [assetId, { score: i, values: [i * 10] }]));
  features.delete('5');
  const groups = mode => groupShoot(rows, features, { 0: 'keep', 5: 'reject' }, mode);
  assert.deepEqual(groups('burst').groups[0].assetIds, ['0', '1']);
  assert.equal(groups('burst').groups[0].representative, '0');
  assert.equal(groups('event').totalGroups, 1);
  assert.deepEqual(groups('similar').groups[1].assetIds, ['2', '3']);
  for (const mode of ['event', 'burst', 'similar']) {
    assert.deepEqual(groups(mode).groups.flatMap(g => g.assetIds).sort(), rows.map(r => r.assetId));
    assert.ok(!groups(mode).representatives.includes('5'));
  }
});

test('model readiness uses advertised input types without generating a response', async () => {
  const services = {}, ctx = { get: name => services[name] };
  const mode = async () => (await modelStatus(ctx)).mode;
  assert.equal(await mode(), 'missing');
  services.agentDefaultModel = { currentSelection: () => ({ provider: 'local', model: 'demo' }) };
  services.llm = { async resolveModelInfo(provider, model) {
    assert.equal(provider, 'local'); assert.equal(model, 'demo'); return { inputModalities: ['text'] };
  } };
  assert.equal(await mode(), 'noAttachments');
  services.attachments = {};
  assert.equal(await mode(), 'text');
  services.llm.resolveModelInfo = async () => ({ inputModalities: ['image'] });
  assert.equal(await mode(), 'vision');
  services.llm.resolveModelInfo = async () => { throw new Error(); };
  assert.equal(await mode(), 'unknown');
});

test('1,403 file scope, first round shortlist, replacement, full-range fallback and confirmed export remain independent', async t => {
  const names = Array.from({ length: 1403 }, (_, i) => 'P' + String(i).padStart(4, '0') + '.CR3');
  const calls = [];
  const io = {
    async opendir() { return { async *[Symbol.asyncIterator]() { for (const name of names) yield { name }; }, async close() {} }; },
    async realpath(file) { return file; },
    async lstat(file) {
      const raw = file.endsWith('.CR3');
      return { isFile: () => raw, isDirectory: () => !raw, isSymbolicLink: () => false, dev: 1, ino: file, size: 10, nlink: 1, ctimeMs: 1, mtimeMs: 1 };
    },
  };
  const pick = row => ({ assetId: row.assetId, reason: 'fixture' });
  const host = createPhotoBackend({ store: memory(), io, paths: path.win32, rawDecoder: null,
    async analyzePhotos({ rows, preference }) {
      assert.equal(preference, '自然抓拍');
      return { title: 'Trip', summary: 'Pair', model: 'stub', inspected: 0,
        items: rows.slice(0, 2).map(pick), shortlist: [rows.at(-1).assetId] };
    },
    async selectPhotos({ rows, preference }) {
      calls.push({ count: rows.length, preference });
      return { summary: 'Replace', model: 'stub', inspected: 0, items: [pick(rows[0]), pick(rows[2])] };
    },
  });
  t.after(() => host.close());
  const { scanId, index } = await host.dispatch({ method: 'scan', confirmed: true, path: 'E:\\Photos' }, owner);
  const byId = new Map(index.map(row => [row.assetId, row]));
  const call = args => host.dispatch({ ...args, scanId }, owner);
  let { task } = await call({ method: 'analyze', reviewMode: 'full', request: '挑两张', preference: '自然抓拍', withImages: false, asTask: true });
  const first = taskVersion(task);
  const change = async (method, args) => {
    task = (await call({ method, ...args, taskId: task.id, revision: task.revision })).task;
  };
  await change('confirmTask', { versionId: first.id });
  const ids = replacementRange(task, 1, byId);
  assert.equal(ids.length, 26);
  assert.equal(ids[2], index.at(-1).assetId);
  await change('suggestTask', { slot: 1, request: '只换第二张', preference: '自然抓拍' });
  assert.equal(taskVersion(task).items[1].assetId, ids[2]);
  assert.equal(taskVersion(task).items[0].assetId, first.items[0].assetId);
  await change('suggestTask', { slot: 1, request: '从所有备选里换', reviewMode: 'full', fullRange: true });
  assert.deepEqual(calls, [{ count: 26, preference: '自然抓拍' }, { count: 1403, preference: '' }]);
  const files = selectionManifest(task, byId, 'E:\\Photos', 'raw');
  assert.equal(files.paths, 'E:\\Photos\\P0000.CR3\nE:\\Photos\\P0001.CR3');
  assert.ok(!files.csv.includes('E:\\'));
  assert.equal(selectionManifest(task, byId, null, 'jpeg').count, 0);
  byId.get(first.items[0].assetId).files[0].name = '=cmd,".CR3';
  assert.ok(selectionManifest(task, byId, null).csv.includes('"\u0027=cmd,"".CR3"'));
});
