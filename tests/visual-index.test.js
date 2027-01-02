import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { createPhotoBackend } from '../src/host/backend.js';
import { openLibrary } from '../src/host/local-library.js';
import { advisePhoto, focusPhotos, analyzePhotos, selectPhotos, describePhotos, visualModelKey, modelStatus } from '../src/host/analysis.js';
import { createReviewRunner } from '../src/host/review-budget.js';
import { createVisualIndex, parseNotes, NOTE_BATCH } from '../src/host/visual-index.js';
import { sample } from '../src/shared/sample.js';
import { queryPhotoIndex } from '../src/shared/photo-index.js';
import { taskVersion } from '../src/shared/tasks.js';

const note = i => [i, '海边', '帆船' + i, '远景', '暖光', ''];
const notes = n => ({ photos: Array.from({ length: n }, (_, i) => note(i + 1)).reverse() });
const item = photo => ({ photo, reason: '选片理由' });

function fakeModel() {
  const route = { provider: 'offline', model: 'test' };
  const calls = [], images = [], answers = [], dimensions = [];
  const services = {
    agentDefaultModel: { currentSelection: () => route },
    attachments: { saveImages: async records => records.map(file => {
      dimensions.push(sharp(file.data).metadata().then(({ width, height }) => [width, height]));
      images.push(file.data.length);
      return { attachmentId: 'fake-' + images.length };
    }) },
    llm: {
      resolveModelInfo: async () => ({ inputModalities: ['text', 'image'] }),
      async prepareCall() { return { config: {}, inputModalities: ['text', 'image'],
        async *stream({ messages, system }) {
          assert.equal(messages.length, 1);
          const content = messages[0].content;
          const text = content.filter(p => p.type === 'text').map(p => p.text).join('\n');
          const index = text.startsWith('{') ? JSON.parse(content[0].text) : null;
          calls.push({ system, text, index, attachments: content.filter(p => p.type === 'image').length });
          const next = answers.shift();
          assert.ok(next, 'Unexpected extra model call');
          const answer = typeof next === 'function' ? await next() : next;
          yield { type: 'block-end', index: 0, block: { type: 'text', text: JSON.stringify(answer) } };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      }; },
    },
  };
  const ctx = { get: name => services[name] };
  return { route, calls, images, answers, dimensions, hooks: {
    modelKey: () => visualModelKey(ctx), modelStatus: () => modelStatus(ctx),
    advisePhoto: options => advisePhoto(ctx, options),
    focusPhotos: options => focusPhotos(ctx, options),
    describePhotos: options => describePhotos(ctx, options),
    analyzePhotos: options => analyzePhotos(ctx, options), selectPhotos: options => selectPhotos(ctx, options),
  } };
}

async function setup(t, size = 6, overrides = {}) {
  const root = path.resolve('.photograph-host-tests');
  await fs.mkdir(root, { recursive: true });
  const folder = await fs.mkdtemp(path.join(root, 'visual-'));
  const profile = await fs.mkdtemp(path.join(root, 'library-'));
  const tables = { library: {}, marks: {}, tasks: {}, reviews: {} };
  const store = { async loadAll() { return { tables: structuredClone(tables) }; },
    async putRecord(table, key, value) { tables[table][key] = structuredClone(value); } };
  const jpg = await sharp({ create: { width: 32, height: 24, channels: 3, background: '#a3471a' } }).jpeg().toBuffer();
  for (let i = 0; i < size; i++) await fs.writeFile(path.join(folder, 'file-' + i + '.jpg'), jpg);
  const model = fakeModel();
  let host, data, opens = 0;
  const call = (args, signal) => host.dispatch({ scanId: data?.scanId, ...args }, { caller: 'user', signal });
  const scan = async () => { data = await call({ method: 'scan', path: folder, confirmed: true }); };
  async function restart() {
    await host?.close();
    const library = await openLibrary(store, profile);
    host = createPhotoBackend({ store, paths: path, library, io: { ...fs,
      async open(...args) { opens++; return fs.open(...args); } }, ...model.hooks, ...overrides });
    assert.equal((await host.dispatch({ method: 'status' })).approved, false);
    await scan();
  }
  await restart();
  t.after(() => host.close());
  const plan = async () => {
    const { visualIndex } = await call({ method: 'modelStatus' });
    return { model: visualIndex.model, uploadIds: data.index.filter(r => !visualIndex.entries.some(([id]) => id === r.assetId)).map(r => r.assetId) };
  };
  return { ...model, call, restart, scan, folder, tables, plan, opens: () => opens,
    ids: () => data.index.map(r => r.assetId), agent: args => host.dispatch({ ...args, scanId: data.scanId }),
    analyze: async (request, extra = {}, signal) => call({ method: 'analyze', asTask: true, request, withImages: true,
      visualPlan: await plan(), ...extra }, signal) };
}

test('direct editing creates no empty task, persists one saved project and opens it after reauthorization', async t => {
  const f = await setup(t, 2);
  const [a,b] = f.ids();
  const file = path.join(f.folder, 'file-1.jpg');
  const originalBytes = await fs.readFile(file);
  const sourceThumbnail = async () => (await f.call({ method: 'preview', assetId: b, size: 'thumbnail' })).dataUrl;
  const initialPreview = await sourceThumbnail();
  const open = assetId => f.call({ method: 'openSinglePhoto', assetId });
  const list = async () => (await f.call({ method: 'listTasks' })).tasks;
  await assert.rejects(f.agent({ method: 'openSinglePhoto', assetId: a }), { code: 'FORBIDDEN' });
  await assert.rejects(open('missing'), { code: 'INVALID_TASK' });
  const first = await open(a);
  assert.ok(first.temporary && first.task.direct);
  assert.deepEqual((await list()), []);
  const { task } = await open(b);
  const req = { taskId: task.id, assetId: b, versionId: task.currentId, revision: task.revision };
  await f.call({ ...req, method: 'photoEditImage' });
  assert.deepEqual(await list(), []);
  await assert.rejects(f.call({ ...req, method: 'savePhotoEdit', assetId: a, settings: {} }), { code: 'INVALID_TASK' });
  await assert.rejects(f.call({ ...req, method: 'confirmTask' }), { code: 'INVALID_TASK' });
  await f.call({ ...req, method: 'savePhotoEdit', settings: { exposure: .55 } });
  assert.equal((await list()).length, 1);
  await f.restart();
  const reopened = await open(b);
  assert.equal(reopened.task.id, task.id);
  assert.equal(reopened.task.photoEdits[b].saved.exposure, .55);
  assert.equal(reopened.task.confirmedId, null);
  const proof = { ...req, method: 'savedThumbnail', revision: reopened.task.revision, engine: 'quick' };
  const edited = await f.call(proof);
  assert.notEqual(edited.dataUrl, initialPreview);
  assert.equal((await f.call({ ...proof, settings: { exposure: -2 } })).dataUrl, edited.dataUrl);
  assert.equal(await sourceThumbnail(), initialPreview);
  assert.deepEqual(await fs.readFile(file), originalBytes);
  await assert.rejects(f.agent(proof), { code: 'FORBIDDEN' });
  assert.equal(f.calls.length, 0);
});

test('an AI handoff in a direct edit preserves the conversation, not a confirmation or an automatic save', async t => {
  const f = await setup(t, 1);
  const [assetId] = f.ids();
  const { task } = await f.call({ method: 'openSinglePhoto', assetId });
  f.answers.push({ summary: '冷一点', adjustments: { warmth: -8 } });
  await f.call({ method: 'askPhoto', assetId, taskId: task.id, versionId: task.currentId, revision: task.revision,
    withImages: false, request: '色调冷一点' });
  const entry = (await f.call({ method: 'openSinglePhoto', assetId })).task.photoEdits[assetId];
  assert.equal(entry.messages[0].adjustments.warmth, -8);
  assert.equal(entry.saved, undefined);
  assert.equal(f.images.length, 0);
});

test('group output is bound to the confirmed selection and saved settings in the right task', async t => {
  const f = await setup(t, 3);
  const [a,b,c] = f.ids();
  let { task } = await f.call({ method: 'createTask', name: 'Post', count: 2 });
  const change = async (method, args = {}) => {
    const res = await f.call({ method, taskId: task.id, versionId: task.currentId, revision: task.revision, ...args });
    if (res.task) task = res.task;
    return res;
  };
  await change('saveTaskSelection', { assetIds: [b, a] });
  const first = task.currentId;
  await assert.rejects(change('exportPick', { assetId: a }), { code: 'INVALID_TASK' });
  await change('confirmTask');
  const original = await change('exportPick', { assetId: a });
  await change('savePhotoEdit', { assetId: a, settings: { exposure: .65 } });
  const saved = await change('exportPick', { assetId: a, settings: { exposure: -2 }, path: 'ignored' });
  assert.notEqual(saved.dataUrl, original.dataUrl);
  assert.equal(saved.dataUrl, (await change('photoEditImage', { assetId: a, settings: { exposure: .65 }, exportCopy: true })).dataUrl);
  assert.equal(saved.dataUrl, (await change('savedThumbnail', { assetId: a })).dataUrl);
  await change('saveTaskSelection', { assetIds: [a, c] });
  await assert.rejects(change('exportPick', { assetId: a }), { code: 'INVALID_TASK' });
  await assert.rejects(change('exportPick', { versionId: first, assetId: c }), { code: 'INVALID_TASK' });
  await assert.rejects(change('exportPick', { versionId: first, revision: 1, assetId: b }), { code: 'TASK_CONFLICT' });
  assert.equal(saved.dataUrl, (await change('exportPick', { versionId: first, assetId: a })).dataUrl);
  await change('exportPick', { versionId: first, assetId: b });
  for (const method of ['exportPick', 'savedThumbnail']) await assert.rejects(f.agent({ method, taskId: task.id,
    revision: task.revision, versionId: first, assetId: a }), { code: 'FORBIDDEN' });
  const other = await f.call({ method: 'createTask', name: 'Cover', count: 1 });
  task = other.task;
  await change('saveTaskSelection', { assetIds: [a] });
  await change('confirmTask');
  assert.equal(original.dataUrl, (await change('exportPick', { assetId: a })).dataUrl);
  assert.equal(f.calls.length, 0);
  await fs.appendFile(path.join(f.folder, 'file-0.jpg'), 'changed');
  await assert.rejects(change('exportPick', { assetId: a }));
});

test('single-photo advice uses one locked pick, isolated from other photos and tasks, without changing the confirmed version', async t => {
  const f = await setup(t, 5);
  const initial = { title: 'Bridge', summary: 'other photos should remain private', suggestions: [item(2), item(5), item(4), item(1)] };
  f.answers.push(notes(5), initial);
  let { task } = await f.analyze('四张');
  const selected = taskVersion(task).items[2].assetId;
  async function change(method, args = {}) {
    const response = await f.call({ method, taskId: task.id, versionId: task.currentId, revision: task.revision,
      assetId: selected, ...args });
    if (response.task) task = response.task;
    return response;
  }
  await change('setTaskLocks', { lockedIds: [selected] });
  await change('confirmTask');
  const frozen = structuredClone(task);
  const advice = { summary: '压高光，保留轮廓。', adjustments: { exposure: -0.3, highlights: -42, shadows: 12, outputPath: 'bad' } };
  f.answers.push(advice);
  await change('askPhoto', { request: '第三张该如何修', withImages: true, visualPlan: await f.plan() });
  const turn = f.calls.at(-1);
  assert.equal(turn.index.photo.name, 'file-3.jpg');
  assert.equal(turn.index.position, 3);
  assert.equal(turn.attachments, 0);
  assert.ok(turn.index.photo.visualNote);
  assert.doesNotMatch(turn.text, /file-[0124]|other photos|选片理由/);
  assert.deepEqual(task.versions, frozen.versions);
  assert.deepEqual(task.lockedIds, frozen.lockedIds);
  assert.equal(task.currentId, frozen.currentId);
  assert.equal(task.confirmedId, frozen.confirmedId);
  let entry = task.photoEdits[selected];
  assert.equal(entry.saved, undefined);
  assert.equal(entry.messages.length, 1);
  assert.equal(entry.messages[0].adjustments.outputPath, undefined);

  const settings = entry.messages[0].adjustments;
  await change('savePhotoEdit', { settings });
  f.answers.push({ summary: '先略微提亮。', adjustments: { shadows: 18 } });
  await change('askPhoto', { request: '再提亮一点', withImages: true, settings });
  assert.equal(f.calls.at(-1).attachments, 1);
  assert.equal(f.calls.at(-1).index.previous.length, 1);
  assert.equal(f.calls.at(-1).index.currentAdjustments.highlights, -42);
  assert.equal(task.photoEdits[selected].saved.shadows, 12);
  assert.equal(task.photoEdits[selected].messages[1].adjustments.highlights, -42);
  f.answers.push({ summary: '仅看参数无法判断。' });
  await change('askPhoto', { request: '这张曝光如何', assetId: taskVersion(task).items[0].assetId,
    withImages: false, visualPlan: await f.plan() });
  assert.equal(f.calls.at(-1).attachments, 0);
  assert.equal(f.calls.at(-1).index.previous.length, 0);
  assert.doesNotMatch(f.calls.at(-1).text, /visualNote|压高光|file-3/);
  f.answers.push(initial);
  const other = await f.analyze('另一组');
  assert.equal(other.task.photoEdits, undefined);
  const bytes = await fs.readFile(path.join(f.folder, 'file-3.jpg'));
  const preview = await change('photoEditImage');
  const copy = await change('photoEditImage', { exportCopy: true, settings });
  assert.match(preview.dataUrl, /^data:image\/jpeg;base64,/);
  assert.notEqual(copy.dataUrl, preview.dataUrl);
  assert.deepEqual(await fs.readFile(path.join(f.folder, 'file-3.jpg')), bytes);
  await f.restart();
  const restored = (await f.call({ method: 'listTasks' })).tasks.find(r => r.id === task.id);
  assert.deepEqual(restored.photoEdits[selected].saved, settings);
  assert.equal(restored.photoEdits[selected].messages.length, 2);
  assert.equal(restored.confirmedId, frozen.confirmedId);
  assert.doesNotMatch(JSON.stringify(restored), /base64,/);
});

test('photo editing rejects invalid targets, stale versions, late AI changes and replaced sources', async t => {
  const f = await setup(t, 3);
  f.answers.push({ title: 'One', summary: 'One', suggestions: [item(1)] });
  const { task } = await f.analyze('One', { withImages: false });
  const base = { method: 'askPhoto', request: '怎么修', taskId: task.id, versionId: task.currentId,
    revision: task.revision, assetId: f.ids()[0], withImages: false };
  for (const method of ['askPhoto', 'savePhotoEdit', 'photoEditImage']) {
    await assert.rejects(f.agent({ ...base, method }), { code: 'FORBIDDEN' });
    await assert.rejects(f.call({ ...base, method, assetId: f.ids()[1] }), { code: 'INVALID_TASK' });
    await assert.rejects(f.call({ ...base, method, versionId: 'older' }), { code: 'INVALID_TASK' });
  }
  assert.equal(f.calls.length, 1);
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  f.answers.push(async () => { started.resolve(); await gate.promise; return { summary: 'late' }; });
  const late = f.call(base);
  await started.promise;
  const { task: changed } = await f.call({ ...base, method: 'savePhotoEdit', settings: { exposure: 1 } });
  gate.resolve();
  await assert.rejects(late, { code: 'TASK_CONFLICT' });
  assert.equal(f.tables.tasks[task.id].photoEdits[base.assetId].messages, undefined);
  await fs.writeFile(path.join(f.folder, 'file-0.jpg'), 'replaced');
  await assert.rejects(f.call({ ...base, method: 'photoEditImage', revision: changed.revision }), { code: 'FILE_CHANGED' });
});

test('ART uses only the selected RAW, retains per-task edits, and sends the rendered thumbnail only on explicit request', async t => {
  const calls = [];
  const render = async options => {
    const { extension, size, read, settings, raw, exportCopy } = options;
    assert.equal(extension, 'dng');
    assert.equal(raw, true);
    assert.equal((await read(0, size)).toString(), 'test raw bytes');
    calls.push({ settings, exportCopy });
    const bytes = await sharp({ create: { width: 1200, height: 600, channels: 3, background: '#234567' } }).jpeg().toBuffer();
    return { bytes, width: 1200, height: 600, elapsedMs: 42 };
  };
  const f = await setup(t, 2, { art: { version: '1.26.5', render } });
  const source = path.join(f.folder, 'file-0.dng');
  await fs.writeFile(source, 'test raw bytes');
  await f.scan();
  const assetId = f.ids()[0];
  const make = async name => {
    const { task } = await f.call({ method: 'createTask', name, count: 1 });
    return (await f.call({ method: 'saveTaskSelection', taskId: task.id,
      revision: task.revision, assetIds: [assetId] })).task;
  };
  let task = await make('Sunset');
  const other = await make('Poster');
  const change = async (method, extra = {}) => {
    const res = await f.call({ method, assetId, engine: 'art', taskId: task.id, versionId: task.currentId,
      revision: task.revision, ...extra });
    if (res.task) task = res.task;
    return res;
  };
  const original = await change('photoEditImage', { path: 'other.dng', command: 'ignore' });
  assert.equal(original.source, 'raw');
  assert.equal(original.engine, 'art');
  assert.equal((await change('photoEditImage')).cached, true);
  await assert.rejects(change('photoEditImage', { assetId: f.ids()[1] }), { code: 'INVALID_TASK' });
  await assert.rejects(f.agent({ method: 'photoEditImage', engine: 'art', assetId }), { code: 'FORBIDDEN' });
  assert.equal(calls.length, 1);
  f.answers.push({ summary: '保留剪影', adjustments: { shadows: -15 } });
  await change('askPhoto', { request: '压暗一点', withImages: false, reviewRender: true });
  assert.equal(f.images.length, 0);
  const first = task.photoEdits[assetId].messages[0].adjustments;
  await change('photoEditImage', { settings: first });
  f.answers.push({ summary: '再暖一点', adjustments: { warmth: 20 } });
  await change('askPhoto', { request: '再暖一点', withImages: true, settings: first, reviewRender: true });
  assert.deepEqual(await f.dimensions[0], [640, 320]);
  assert.equal(f.images.length, 1);
  assert.equal(calls.length, 2);
  assert.match(f.calls[1].system, /CURRENT ART render/);
  assert.deepEqual(f.calls[1].index.currentAdjustments, first);
  assert.deepEqual(f.calls[1].index.previous[0].adjustments, first);
  assert.equal((await f.plan()).uploadIds.length, 2);
  const second = task.photoEdits[assetId].messages[1];
  assert.deepEqual(second.before, first);
  assert.equal(second.adjustments.shadows, -15);
  assert.equal(second.adjustments.warmth, 20);
  await change('savePhotoEdit', { settings: second.adjustments, before: first });
  assert.equal(task.photoEdits[assetId].manual, undefined);
  await change('photoEditImage', { settings: second.adjustments, exportCopy: true });
  assert.equal(calls.at(-1).exportCopy, true);
  await change('savePhotoEdit', { settings: { contrast: 12 }, before: second.adjustments });
  await f.restart();
  const { tasks, artVersion } = await f.call({ method: 'listTasks' });
  assert.equal(artVersion, '1.26.5');
  assert.deepEqual(tasks.find(v => v.id === task.id).photoEdits, task.photoEdits);
  assert.equal(task.photoEdits[assetId].manual.length, 1);
  assert.equal(tasks.find(v => v.id === other.id).photoEdits, undefined);
  assert.doesNotMatch(JSON.stringify(task), /data:image|base64|test raw bytes/);
  assert.equal(await fs.readFile(source, 'utf8'), 'test raw bytes');
  await change('photoEditImage');
  await fs.writeFile(source, 'replaced raw bytes');
  await assert.rejects(change('photoEditImage'), { code: 'FILE_CHANGED' });
});

test('a single sync write preserves locks, saved engines, local history and other tasks; undo survives reopening', async t => {
  let renders = 0;
  const f = await setup(t, 3, { art: { version: '1.26.5', async render() { renders++; throw new Error('No background render'); } } });
  const ids = f.ids(), [src, old, fresh] = ids;
  const make = async name => (await f.call({ method: 'createTask', name, assetIds: ids, count: 3, useSelection: true })).task;
  let task = await make('A');
  const other = await make('B');
  const change = async (method, options = {}) => {
    const result = await f.call({ method, taskId: task.id, revision: task.revision, versionId: task.currentId, ...options });
    if (result.task) task = result.task;
    return result;
  };
  await change('setTaskLocks', { lockedIds: [old] });
  await change('confirmTask');
  await change('savePhotoEdit', { assetId: old, engine: 'quick', settings: { exposure: -.5, saturation: 12 } });
  const exportImage = async () => (await change('exportPick', { assetId: old })).dataUrl;
  const original = await exportImage();
  const before = structuredClone(task);
  const options = { assetId: src, targetIds: [old, fresh], settings: { exposure: 1, warmth: 15 }, fields: ['warmth'] };
  await assert.rejects(change('syncPhotoEdits', options), { code: 'INVALID_TASK' });
  await change('syncPhotoEdits', { ...options, overwrite: true });
  assert.equal(task.revision, before.revision + 1);
  assert.equal(task.batchUndo, undefined);
  assert.deepEqual(task.lastSync.ids, [old, fresh]);
  assert.equal(task.photoEdits[src], undefined);
  assert.equal(task.photoEdits[old].savedEngine, 'quick');
  assert.equal(task.photoEdits[fresh].savedEngine, 'art');
  assert.equal(task.photoEdits[old].saved.exposure, -.5);
  assert.equal(task.photoEdits[old].saved.saturation, 12);
  assert.equal(task.photoEdits[fresh].saved.exposure, 0);
  assert.equal(task.photoEdits[fresh].saved.warmth, 15);
  assert.deepEqual(task.versions, before.versions);
  assert.equal(task.confirmedId, before.confirmedId);
  assert.deepEqual(task.lockedIds, before.lockedIds);
  assert.equal(f.calls.length, 0);
  assert.equal(renders, 0);
  assert.notEqual(await exportImage(), original);
  const syncId = task.lastSync.id;
  await f.restart();
  const list = (await f.call({ method: 'listTasks' })).tasks;
  assert.deepEqual(list.find(row => row.id === other.id), other);
  task = list.find(row => row.id === task.id);
  assert.equal(task.lastSync.id, syncId);
  await change('savePhotoEdit', { assetId: src, engine: 'quick', settings: { exposure: .4 } });
  await change('undoPhotoSync', { syncId });
  assert.equal(task.photoEdits[src].saved.exposure, .4);
  assert.deepEqual(task.photoEdits[old], before.photoEdits[old]);
  assert.equal(task.photoEdits[fresh], undefined);
  assert.equal(await exportImage(), original);
  assert.equal(task.lastSync, undefined);
  await assert.rejects(change('undoPhotoSync', { syncId }), { code: 'INVALID_TASK' });
});

test('sync rejects out-of-scope or stale requests without partial saves and cannot undo over newer work', async t => {
  const f = await setup(t, 4, { art: null });
  const [a, b, c, outsider] = f.ids();
  let { task } = await f.call({ method: 'createTask', name: 'batch', assetIds: [a, b, c], count: 3, useSelection: true });
  const batch = { method: 'syncPhotoEdits', taskId: task.id, versionId: task.currentId, revision: task.revision,
    assetId: a, settings: { exposure: .5 }, fields: ['exposure'], targetIds: [b, c] };
  await assert.rejects(f.agent(batch), { code: 'FORBIDDEN' });
  for (const invalid of [{ assetId: outsider }, { targetIds: [a, b] }, { targetIds: [b, b] },
    { targetIds: [b, outsider] }, { targetIds: [] }, { versionId: 'bad' }, { fields: [] }, { fields: ['unsupported'] },
    { settings: { exposure: 7 } }, { settings: { exposure: 0 } }]) {
    await assert.rejects(f.call({ ...batch, ...invalid }), { code: 'INVALID_TASK' });
  }
  assert.deepEqual((await f.call({ method: 'listTasks' })).tasks[0], task);
  task = (await f.call(batch)).task;
  const undo = { method: 'undoPhotoSync', syncId: task.lastSync.id, versionId: task.currentId, taskId: task.id, revision: task.revision };
  await assert.rejects(f.agent(undo), { code: 'FORBIDDEN' });
  await assert.rejects(f.call(batch), { code: 'TASK_CONFLICT' });
  await assert.rejects(f.call({ ...undo, syncId: 'wrong' }), { code: 'INVALID_TASK' });
  task = (await f.call({ ...undo, method: 'savePhotoEdit', assetId: b, settings: { exposure: 1 } })).task;
  assert.equal(task.lastSync, undefined);
  await assert.rejects(f.call({ ...undo, revision: task.revision }), { code: 'INVALID_TASK' });
  assert.equal(task.photoEdits[b].saved.exposure, 1);
  assert.equal(task.photoEdits[c].saved.exposure, .5);
  await fs.writeFile(path.join(f.folder, 'file-2.jpg'), 'changed');
  await assert.rejects(f.call({ ...batch, settings: { exposure: -.5 }, overwrite: true, revision: task.revision }), { code: 'FILE_CHANGED' });
  assert.equal(f.tables.tasks[task.id].revision, task.revision);
});

test('owner can detect a newly installed ART and render a RAW-only draft without reopening the directory', async t => {
  let installed = false, checks = 0, renders = 0;
  const f = await setup(t, 1, { detectArt() {
    checks++;
    return installed ? { exe: 'trusted', version: '1.26.12', async render(args) {
      renders++;
      assert.equal(args.exe, 'trusted');
      assert.equal(args.raw, true);
      return { bytes: Buffer.from('preview') };
    } } : null;
  } });
  await fs.writeFile(path.join(f.folder, 'a.CR3'), 'test raw bytes');
  await f.scan();
  const list = () => f.call({ method: 'listTasks' });
  const info = await list();
  assert.equal(info.artTarget, process.platform + '-' + process.arch);
  assert.equal(info.artVersion, null);
  await assert.rejects(f.agent({ method: 'refreshArt' }), { code: 'FORBIDDEN' });
  await assert.rejects(f.call({ method: 'refreshArt', scanId: 'expired' }), { code: 'STALE_SCOPE' });
  assert.equal(checks, 1);
  const assetId = f.ids()[0];
  const { task } = await f.call({ method: 'openSinglePhoto', assetId });
  const args = { method: 'photoEditImage', taskId: task.id, revision: task.revision, versionId: task.currentId, assetId, engine: 'art' };
  await assert.rejects(f.call(args), { code: 'ART_UNAVAILABLE' });
  assert.equal((await f.call({ method: 'refreshArt' })).artVersion, null);
  installed = true;
  const result = await f.call({ method: 'refreshArt', exe: 'ignored' });
  assert.equal(result.artVersion, '1.26.12');
  assert.equal(result.exe, undefined);
  assert.equal((await list()).artVersion, result.artVersion);
  assert.equal(renders, 0);
  assert.equal((await f.call(args)).engine, 'art');
  assert.equal(renders, 1);
  assert.equal(checks, 3);
  assert.equal(f.calls.length, 0);
  assert.deepEqual((await list()).tasks, []);
});

test('ART is optional, allows one render at a time, aborts on rescan and bounds its cache', async t => {
  const started = Promise.withResolvers();
  let renders = 0;
  const f = await setup(t, 1, { art: { version: 'test', async render({ signal }) {
    if (++renders === 1) {
      started.resolve();
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      signal.throwIfAborted();
    }
    return { bytes: Buffer.from('preview') };
  } } });
  f.answers.push({ title: 'one', summary: 'one', suggestions: [item(1)] });
  const { task } = await f.analyze('one', { withImages: false });
  const render = contrast => f.call({ method: 'photoEditImage', engine: 'art', taskId: task.id,
    assetId: f.ids()[0], versionId: task.currentId, settings: { contrast } });
  const pending = assert.rejects(render(0), { name: 'AbortError' });
  await started.promise;
  await assert.rejects(render(1), { code: 'RAW_BUSY' });
  await f.scan();
  await pending;
  for (let i = 0; i <= 4; i++) await render(i);
  assert.equal((await render(1)).cached, true);
  assert.equal((await render(0)).cached, undefined);
  assert.equal(renders, 7);
  const missing = await setup(t, 1, { art: null });
  const { tasks } = await missing.call({ method: 'listTasks', scanId: 'sample' });
  const pick = tasks[0];
  const args = { scanId: 'sample', method: 'photoEditImage', taskId: pick.id, versionId: pick.currentId,
    assetId: taskVersion(pick).items[0].assetId };
  await assert.rejects(missing.call({ ...args, engine: 'art' }), { code: 'ART_UNAVAILABLE' });
  assert.match((await missing.call(args)).dataUrl, /^data:image\/jpeg/);
});

test('single edits distinguish previous notes, the real ART thumbnail, and unchanged settings', async t => {
  const stats = { luma05: 20, luma95: 144, rgbPeak99: 207, chroma90: 99, trial: { exposure: .7 } };
  const f = await setup(t, 2, { art: { version: '1.26.5', render: async () => ({
    bytes: await sharp({ create: { width: 900, height: 600, channels: 3, background: '#885511' } }).jpeg().toBuffer(),
    advice: stats, width: 900, height: 600,
  }) } });
  f.answers.push(notes(2), { title: 'Leaf', summary: 'Leaves', suggestions: [item(1)] });
  let { task } = await f.analyze('leaf');
  const assetId = taskVersion(task).items[0].assetId;
  const ask = async extra => {
    const result = await f.call({ method: 'askPhoto', assetId, engine: 'art', taskId: task.id, revision: task.revision,
      versionId: task.currentId, request: '再看看，变化不明显', settings: { highlights: -42, warmth: 3 },
      withImages: true, ...extra });
    task = result.task;
    return task.photoEdits[assetId].messages.at(-1);
  };
  f.answers.push({ summary: '只参考原图描述', adjustments: { warmth: 3 } });
  const cached = await ask({ visualPlan: await f.plan() });
  assert.equal(cached.source, 'description');
  assert.equal(cached.unchanged, true);
  assert.equal(cached.adjustments, undefined);
  assert.equal(f.calls.at(-1).attachments, 0);
  assert.match(f.calls.at(-1).system, /NOT seen the current/);
  assert.equal(f.calls.at(-1).index.rawPreviewStats, undefined);
  f.answers.push({ summary: '试调', adjustments: { exposure: 0.7, warmth: 'bad' } });
  const strong = await ask({ reviewRender: true, strength: 'strong' });
  const call = f.calls.at(-1);
  assert.equal(strong.source, 'render');
  assert.equal(strong.adjustments.warmth, 3);
  assert.equal(strong.adjustments.exposure, 0.7);
  assert.equal(call.attachments, 1);
  assert.equal(call.index.strength, 'strong');
  assert.deepEqual(call.index.rawPreviewStats, stats);
  assert.match(call.system, /CLEAR visible/);
  f.answers.push({ summary: '未看到照片' });
  const textOnly = await ask({ withImages: false, reviewRender: true });
  assert.equal(textOnly.source, 'text');
  assert.equal(f.calls.at(-1).attachments, 0);
  assert.equal(f.calls.at(-1).index.rawPreviewStats, undefined);
  assert.doesNotMatch(JSON.stringify(task), /rgbPeak99|data:image/);
});

const toneStep = (title, adjustments) => ({ title, adjustments, reason: '让暗部更清晰', check: '检查水面的反光' });
async function guidedFixture(t) {
  const renders = [];
  const f = await setup(t, 2, { art: { version: '1.26.5', render: async ({ settings }) => {
    renders.push(settings);
    const bytes = await sharp({ create: { width: 1200, height: 800, channels: 3,
      background: { r: Math.round(100 + 50 * settings.exposure), g: 70, b: 80 } } }).jpeg().toBuffer();
    return { bytes, width: 1200, height: 800, elapsedMs: 300 };
  } } });
  const assetId = f.ids()[0];
  let { task } = await f.call({ method: 'createTask', name: 'Edit a single sunset', count: 1 });
  const entry = () => task.photoEdits?.[assetId];
  const plan = () => entry()?.plan;
  const change = async (method, extra = {}, signal) => {
    const active = plan(), step = active?.steps[active.index];
    const result = await f.call({ assetId, method, taskId: task.id, versionId: task.currentId, revision: task.revision,
      engine: 'art', withImages: true, reviewRender: true, planId: active?.id, step: active?.index,
      settings: active?.state === 'review' ? step?.adjustments : step?.before,
      request: '保留水面层次', ...extra }, signal);
    task = result.task;
    return result;
  };
  await change('saveTaskSelection', { assetIds: [assetId] });
  await change('confirmTask');
  return { ...f, planIndex: f.plan, renders, change, task: () => task, plan, entry, assetId };
}

test('a successful handoff keeps the manual starting point without changing the saved or confirmed result', async t => {
  const f = await guidedFixture(t);
  const selection = f.task().confirmedId;
  await f.change('savePhotoEdit', { settings: { exposure: .25 } });
  const saved = f.entry().saved;
  const manual = { ...saved, exposure: .55, shadows: 20 };
  const handoff = { settings: manual, before: saved, withImages: false, reviewRender: false };
  f.answers.push({});
  await assert.rejects(f.change('askPhoto', handoff));
  assert.equal(f.entry().manual.length, 1);
  f.answers.push({ summary: '再暖一点', adjustments: { warmth: 6 } });
  await f.change('askPhoto', handoff);
  const note = f.entry().messages[0];
  assert.deepEqual(f.entry().manual.map(m => m.adjustments), [saved, manual]);
  assert.deepEqual(f.entry().manual[1].before, saved);
  assert.deepEqual(f.calls.at(-1).index.currentAdjustments, manual);
  assert.deepEqual(note.before, manual);
  assert.deepEqual(note.adjustments, { ...manual, warmth: 6 });
  assert.equal(f.images.length, 0);
  assert.deepEqual(f.entry().saved, saved);
  assert.equal(f.task().confirmedId, selection);
  f.answers.push({ summary: '保留这个效果' });
  await f.change('askPhoto', { ...handoff, settings: note.adjustments, before: manual });
  assert.equal(f.entry().manual.length, 2, 'AI results do not become manual edits');
  await f.change('savePhotoEdit', handoff);
  assert.equal(f.entry().manual.length, 2, 'saving the checkpoint does not duplicate it');
  assert.deepEqual(f.entry().saved, manual);
  assert.doesNotMatch(JSON.stringify(f.entry()), /data:image|base64/);
});

test('planning from manual controls records a single checkpoint but does not mark it saved', async t => {
  const f = await guidedFixture(t);
  const options = { settings: { exposure: .35, contrast: 12 }, before: {} };
  for (let i = 0; i < 2; i++) {
    f.answers.push({ summary: '只调阴影', steps: [toneStep('提亮', { shadows: 8 })] });
    await f.change('planPhoto', options);
  }
  assert.equal(f.entry().manual.length, 1);
  assert.equal(f.entry().manual[0].engine, 'art');
  assert.deepEqual(f.entry().manual[0].adjustments, f.plan().initial);
  assert.equal(f.plan().initial.exposure, .35);
  assert.equal(f.entry().saved, undefined);
});

test('plan, render, review and revise keep a separate undoable version for each visible change', async t => {
  const f = await guidedFixture(t);
  const before = f.task();
  f.answers.push({ summary: '先提亮，再调色', steps: [
    toneStep('亮度', { exposure: 0.45, file: 'secret' }), toneStep('调色', { warmth: 18 })] });
  await f.change('planPhoto');
  assert.equal(f.plan().state, 'ready');
  assert.equal(f.entry().messages, undefined);
  assert.equal(f.plan().steps[1].before.exposure, 0.45);
  assert.equal(f.plan().steps[1].adjustments.exposure, 0.45);
  assert.doesNotMatch(JSON.stringify(f.entry()), /secret/);
  assert.equal(f.calls[0].attachments, 1);
  assert.match(f.calls[0].system, /Plan a retouch/);
  assert.equal(f.renders.length, 1);
  await assert.rejects(f.change('reviewPhotoStep'), { code: 'INVALID_EDIT_PLAN' });
  await assert.rejects(f.change('applyPhotoStep', { settings: { exposure: 1 } }), { code: 'INVALID_EDIT_PLAN' });
  await f.change('applyPhotoStep', { adjustments: { exposure: -1 } });
  assert.equal(f.renders[1].exposure, 0.45);
  assert.equal(f.plan().state, 'review');
  assert.equal(f.calls.length, 1);
  assert.equal(f.entry().saved, undefined);
  await assert.rejects(f.change('applyPhotoStep'), { code: 'INVALID_EDIT_PLAN' });
  await assert.rejects(f.change('reviewPhotoStep', { withImages: false }), { code: 'INVALID_EDIT_PLAN' });
  f.answers.push({ action: 'revise', summary: '水面已经偏暖', next: toneStep('降温', { warmth: -14 }) });
  await f.change('reviewPhotoStep');
  assert.equal(f.plan().state, 'ready');
  assert.equal(f.plan().steps[1].adjustments.warmth, -14);
  assert.equal(f.entry().messages[0].review, '水面已经偏暖');
  assert.deepEqual(f.entry().messages[0].revision, { previous: ['调色'], replacement: '降温' });
  assert.match(f.calls[1].system, /Review the rendered step/);
  assert.equal(f.calls[1].index.currentAdjustments.exposure, 0.45);
  assert.equal(f.calls[1].index.evidence.current.before.exposure, 0);
  assert.equal(f.renders.length, 2);
  await f.restart();
  assert.deepEqual((await f.call({ method: 'listTasks' })).tasks[0].photoEdits, f.task().photoEdits);
  await f.change('applyPhotoStep');
  f.answers.push({ action: 'finish', summary: '保留这版' });
  await f.change('reviewPhotoStep');
  assert.equal(f.plan().state, 'done');
  assert.equal(f.entry().messages.length, 2);
  assert.deepEqual(f.entry().messages[1].before, f.entry().messages[0].adjustments);
  assert.equal(f.entry().messages[1].adjustments.warmth, -14);
  assert.equal(f.entry().saved, undefined);
  assert.deepEqual(f.task().versions, before.versions);
  assert.equal(f.task().confirmedId, before.confirmedId);
  assert.equal(f.images.length, 3);
  for (const size of await Promise.all(f.dimensions)) assert.equal(Math.max(...size), 640);
  assert.equal((await f.planIndex()).uploadIds.length, 2);
  await assert.rejects(f.change('applyPhotoStep'), { code: 'INVALID_EDIT_PLAN' });
});

test('guided edits require the active owner, the correct target, live model and explicit thumbnail permission', async t => {
  const f = await guidedFixture(t);
  for (const method of ['planPhoto','applyPhotoStep','reviewPhotoStep']) {
    await assert.rejects(f.agent({ method, taskId: f.task().id }), { code: 'FORBIDDEN' });
    await assert.rejects(f.change(method, { assetId: f.ids()[1] }), { code: 'INVALID_TASK' });
  }
  for (const args of [{ engine: 'quick' }, { reviewRender: false }, { withImages: false }, { visualPlan: {} }]) {
    await assert.rejects(f.change('planPhoto', args));
  }
  assert.equal(f.images.length, 0);
  f.answers.push({ summary: '坏数据', steps: [toneStep('曝光', { exposure: 'exec' })] });
  await assert.rejects(f.change('planPhoto'), { code: 'INVALID_EDIT_PLAN' });
  assert.equal(f.plan(), undefined);
  f.answers.push({ summary: '亮度', steps: [toneStep('曝光', { exposure: 0.6 })] });
  await f.change('planPhoto');
  await assert.rejects(f.change('applyPhotoStep', { planId: 'stale' }), { code: 'INVALID_EDIT_PLAN' });
  f.route.model = 'changed';
  await assert.rejects(f.change('applyPhotoStep'), { code: 'INVALID_EDIT_PLAN' });
  assert.equal(f.entry().messages, undefined);
  f.route.model = 'test';
  await fs.writeFile(path.join(f.folder,'file-0.jpg'), 'replaced');
  await assert.rejects(f.change('applyPhotoStep'), { code: 'FILE_CHANGED' });
  assert.equal(f.images.length, 2);
});

test('a cancelled or failed review retains its rendered frame and cannot overwrite a newer task', async t => {
  const f = await guidedFixture(t);
  f.answers.push({ summary: '试调', steps: [toneStep('提亮', { exposure: 0.3 })] });
  await f.change('planPhoto');
  await f.change('applyPhotoStep');
  const checkpoint = structuredClone(f.entry());
  const controller = new AbortController();
  f.answers.push(() => { controller.abort(); return { action: 'finish', summary: 'late' }; });
  await assert.rejects(f.change('reviewPhotoStep', {}, controller.signal), { name: 'AbortError' });
  assert.deepEqual(f.entry(), checkpoint);
  f.answers.push({ summary: '未完整返回' });
  await assert.rejects(f.change('reviewPhotoStep'), { code: 'INVALID_EDIT_PLAN' });
  assert.deepEqual(f.entry(), checkpoint);
  const ready = Promise.withResolvers(), gate = Promise.withResolvers();
  f.answers.push(async () => { ready.resolve(); await gate.promise; return { summary: 'late', action: 'finish' }; });
  const delayed = f.change('reviewPhotoStep');
  await ready.promise;
  await f.change('savePhotoEdit');
  gate.resolve();
  await assert.rejects(delayed, { code: 'TASK_CONFLICT' });
  assert.equal(f.plan().state, 'review');
  assert.deepEqual(f.entry().saved, checkpoint.messages[0].adjustments);
  f.answers.push({ summary: '可以了', action: 'finish' });
  await f.change('reviewPhotoStep');
  assert.equal(f.plan().state, 'done');
});

test('automatic edits stop on repeats and cap corrections at three rendered steps', async t => {
  const f = await guidedFixture(t);
  f.answers.push({ summary: '试调', steps: [toneStep('暖', { warmth: 7 })] });
  await f.change('planPhoto');
  await f.change('applyPhotoStep');
  f.answers.push({ summary: '回到原样', action: 'revise', next: toneStep('冷', { warmth: 0 }) });
  await f.change('reviewPhotoStep');
  assert.equal(f.plan().stop, 'repeat');
  f.answers.push({ summary: '再试', steps: [toneStep('暖', { warmth: 12 }),toneStep('提亮',{ exposure: 0.35 })] });
  await f.change('planPhoto', { settings: { warmth: 7 } });
  for (let i = 0; i < 3; i++) {
    await f.change('applyPhotoStep');
    f.answers.push({ summary: '检查效果', action: i === 0 ? 'continue' : 'revise',
      next: toneStep('调色', { saturation: 10 + i }) });
    await f.change('reviewPhotoStep');
  }
  assert.equal(f.plan().stop, 'limit');
  assert.equal(f.entry().messages.length, 4);
  await assert.rejects(f.change('applyPhotoStep'), { code: 'INVALID_EDIT_PLAN' });
});

test('one inventory drives independent projects after restart, task edits and discussion without repeat uploads', async t => {
  const f = await setup(t);
  f.answers.push(notes(6), { title: 'project-A', summary: 'private-A', suggestions: [item(1), item(2)] });
  const first = await f.analyze('私人要求甲', { preference: '偏好甲' });
  assert.equal(first.inspected, 6);
  assert.equal(first.reused, 0);
  assert.doesNotMatch(f.calls[0].text, /私人要求|偏好甲|file-|\.jpg/);
  assert.deepEqual(f.calls[1].index.photos[0].visualNote, note(1).slice(1));
  const { task: confirmed } = await f.call({ method: 'confirmTask', taskId: first.task.id,
    revision: first.task.revision, versionId: first.task.currentId });
  await f.restart();
  const before = f.opens();
  f.answers.push({ title: 'project-B', summary: '另选', suggestions: [item(3), item(4)] });
  const second = await f.analyze('单独任务乙');
  assert.equal(second.reused, 6);
  assert.equal(second.inspected, 0);
  assert.notEqual(first.task.id, second.task.id);
  assert.doesNotMatch(f.calls[2].text, /project-A|private-A|私人要求甲|偏好甲|选片理由/);
  assert.equal(f.calls[2].index.photos.length, 6);
  f.answers.push({ summary: '仅换第二张', choices: [item(5)] }, { summary: '解释' });
  const change = async (task, extra) => (await f.call({ method: 'suggestTask', taskId: task.id, revision: task.revision,
    withImages: true, visualPlan: await f.plan(), ...extra })).task;
  const next = await change(second.task, { request: '换第二张', slot: 1 });
  const last = await change(next, { request: '为什么', discuss: true });
  assert.equal(taskVersion(last).reused, 6);
  assert.equal(taskVersion(last).discussion[0].reused, 2);
  assert.equal(f.calls.at(-1).index.photos.length, 2);
  assert.equal(f.opens(), before);
  assert.deepEqual(f.calls.map(c => c.attachments), [1, 0, 0, 0, 0]);
  assert.equal(f.tables.tasks[confirmed.id].confirmedId, first.task.currentId);
  assert.equal(f.tables.tasks[last.id].confirmedId, null);
  assert.doesNotMatch(JSON.stringify(f.tables.tasks), /visualNote|帆船1/);
});

test('scope, model, fingerprint and cache clearing prevent unexpected reads or uploads', async t => {
  const f = await setup(t, 3);
  const [a, b, c] = f.ids();
  const answer = { summary: 'done', suggestions: [] };
  f.answers.push(notes(2), answer, notes(1), answer);
  await f.analyze('A', { assetIds: [a, b] });
  const partial = await f.analyze('B', { assetIds: [b, c] });
  assert.deepEqual([partial.inspected, partial.reused], [1, 1]);
  assert.equal(f.calls.at(-1).index.photos.length, 2);
  await assert.rejects(f.agent({ method: 'modelStatus' }), { code: 'FORBIDDEN' });
  const warm = await f.plan();
  assert.deepEqual(warm.uploadIds, []);
  f.route.model = 'other';
  assert.equal((await f.plan()).uploadIds.length, 3);
  await assert.rejects(f.analyze('C', { visualPlan: warm }), { code: 'STALE_ANALYSIS' });
  f.route.model = 'test';
  await fs.utimes(path.join(f.folder, 'file-1.jpg'), new Date(), new Date(Date.now() + 10000));
  await assert.rejects(f.analyze('D'), { code: 'FILE_CHANGED' });
  await f.scan();
  assert.deepEqual((await f.plan()).uploadIds, [b]);
  await assert.rejects(f.analyze('E', { visualPlan: warm }), { code: 'STALE_ANALYSIS' });
  await f.call({ method: 'librarySettings', update: { clearNotes: true } });
  assert.equal((await f.plan()).uploadIds.length, 3);
  assert.equal(f.calls.length, 4);
  assert.equal(f.images.length, 2);
});

test('metadata only and explicit direct vision bypass the shared description layer', async t => {
  const f = await setup(t, 2);
  const answer = { summary: 'done', suggestions: [] };
  f.answers.push(notes(2), answer, answer, answer);
  await f.analyze('先描述');
  await f.analyze('文字', { withImages: false });
  await f.analyze('直接看图', { visualPlan: undefined });
  assert.deepEqual(f.calls.map(c => c.attachments), [1, 0, 0, 1]);
  for (const call of f.calls.slice(-2)) assert.doesNotMatch(call.text, /visualNote|帆船/);
  assert.deepEqual((await f.plan()).uploadIds, []);
});

test('local visual search matches all words without exposing notes to agent queries', async t => {
  const f = await setup(t, 3);
  f.answers.push(notes(3), { summary: '只做分析', suggestions: [] });
  await f.analyze('画面');
  const { visualIndex } = await f.call({ method: 'modelStatus' });
  const map = new Map(visualIndex.entries);
  const rows = f.ids().map((assetId, i) => ({ assetId, name: 'file-' + i, files: [{ name: 'file-' + i + '.jpg' }], pair: 'jpeg-only' }));
  const query = text => queryPhotoIndex(rows, {}, { text }, map).rows.map(row => row.assetId);
  assert.deepEqual(query('海边 帆船2'), [f.ids()[1]]);
  assert.deepEqual(query('海边 阴天'), []);
  assert.deepEqual(query('file-2'), [f.ids()[2]]);
  const tool = await f.agent({ method: 'query' });
  assert.doesNotMatch(JSON.stringify(tool), /帆船|暖光|visualNote/);
  assert.equal(f.calls.length, 2);
});

test('switching off local caching clears descriptions across reloads', async t => {
  const f = await setup(t, 2);
  f.answers.push(notes(2), { summary: 'done', suggestions: [] });
  await f.analyze('first');
  const warm = await f.plan();
  await f.call({ method: 'librarySettings', update: { cache: false } });
  assert.equal((await f.call({ method: 'modelStatus' })).visualIndex, undefined);
  await assert.rejects(f.call({ method: 'analyze', request: 'old', withImages: true, visualPlan: warm }), { code: 'STALE_ANALYSIS' });
  await f.call({ method: 'librarySettings', update: { cache: true } });
  await f.restart();
  assert.equal((await f.plan()).uploadIds.length, 2);
  assert.equal(f.images.length, 1);
});

test('1,403 photos in 141 bursts use three initial sheets, then zero for a second task and six for detailed review', async () => {
  const model = fakeModel();
  const rows = Array.from({ length: 1403 }, (_, i) => ({
    assetId: 'frame' + i, name: 'photo-' + i + '.jpg', camera: 'Test', pair: 'jpeg-only',
    hasPreview: true, files: [], capturedAt: new Date(Date.UTC(2026, 1, 1) - Math.floor(i / 10) * 3600000 - i % 10 * 1000).toISOString(),
  }));
  const album = { scanId: 'virtual', key: 'test', index: rows, stats: new Map() };
  const saved = new Map();
  const visualIndex = createVisualIndex({
    ...model.hooks, safeDirectory: async () => {}, checkedStat: async () => {},
    library: { settings: () => ({ available: true }), readNote: k => saved.get(k), writeNote: (k, v) => saved.set(k, v) },
  });
  const run = createReviewRunner({ ...model.hooks, visualIndex,
    readFeatures: async (_, chunk) => chunk.map(() => ({ values: [1], score: 1 })),
  });
  const data = await sharp({ create: { width: 24, height: 24, channels: 3, background: 'white' } }).jpeg().toBuffer();
  const reads = [];
  function review(request, reviewMode) {
    const known = new Map(visualIndex.status(album).entries);
    const plan = { model: model.hooks.modelKey(), uploadIds: rows.map(row => row.assetId).filter(id => !known.has(id)) };
    return run(album, plan, { reviewMode, request, rows, signal: new AbortController().signal, withImages: true,
      readPreview: async id => {
        reads.push(id);
        return { size: 'thumbnail', mime: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,' + data.toString('base64') };
      },
    }, model.hooks.analyzePhotos);
  }
  const answer = { summary: 'ok', suggestions: [item(1), item(2)] };
  model.answers.push(notes(36), answer, answer, { priorities: [1, 2] }, answer);
  const first = await review('选两张发朋友圈');
  assert.equal(first.inspected, 36);
  assert.equal(saved.size, 36);
  assert.equal(first.review.groups, 141);
  const next = await review('另一任务选两张海报', 'quick');
  assert.deepEqual([next.inspected, next.reused], [0, 36]);
  assert.equal(reads.length, 36);
  const fine = await review('精细选两张', 'fine');
  assert.equal(fine.review.expanded, 18);
  assert.equal(fine.review.final, 24);
  assert.equal(fine.reused, 36);
  assert.equal(saved.size, 36);
  assert.equal(reads.length, 60);
  assert.deepEqual(model.calls.map(c => c.attachments), [3, 0, 0, 0, 6]);
  assert.deepEqual(model.calls.slice(1).map(c => c.index.photos.length), [36, 36, 36, 24]);
});

test('default review reduces a repeated shoot before indexing, reuses notes, then expands for detail or complete review', async t => {
  const f = await setup(t, 60);
  const answer = { summary: 'done', suggestions: [item(1), item(2)] };
  f.answers.push(notes(2), answer, answer);
  const a = await f.analyze('选两张');
  assert.equal(a.inspected, 2);
  assert.equal(a.coverage.mode, 'quick');
  assert.equal(a.task.assetIds.length, 60);
  assert.equal(taskVersion(a.task).coverage.considered, 2);
  const b = await f.analyze('海报选两张');
  assert.equal(b.reused, 2);
  assert.equal(b.inspected, 0);
  assert.equal(f.images.length, 1);
  assert.ok(f.calls[1].system.includes('shortlist'));
  const confirmed = (await f.call({ method: 'confirmTask', taskId: a.task.id, revision: a.task.revision, versionId: a.task.currentId })).task;
  f.answers.push({ priorities: [1] }, answer);
  const fine = await f.analyze('选两张', { reviewMode: 'fine' });
  assert.equal(fine.coverage.mode, 'fine');
  assert.equal(fine.coverage.first, 2);
  assert.equal(fine.coverage.expanded, 22);
  assert.equal(fine.coverage.final, 24);
  assert.equal(fine.inspected, 24);
  assert.equal(fine.reused, 2);
  assert.equal(f.calls.at(-2).index.photos[0].groupSize, 60);
  assert.equal(f.calls.at(-1).attachments, 6);
  assert.deepEqual(await f.dimensions.at(-1), [1024, 896]);
  assert.equal((await f.plan()).uploadIds.length, 58, 'direct high-detail previews are not silently indexed');
  f.answers.push(notes(48), notes(10), { summary: 'last', choices: [item(60), item(59)] });
  const { task } = await f.call({ method: 'suggestTask', taskId: confirmed.id, revision: confirmed.revision, request: '从全部再选两张',
    reviewMode: 'full', withImages: true, visualPlan: await f.plan() });
  assert.equal(taskVersion(task).coverage.considered, 60);
  assert.equal(taskVersion(task).items[0].assetId, a.task.assetIds[59]);
  assert.equal(task.confirmedId, confirmed.confirmedId);
  assert.deepEqual((await f.plan()).uploadIds, []);
});

test('bad priorities stop the detail pass and never create a draft or silently switch to full review', async t => {
  const f = await setup(t, 40);
  f.answers.push(notes(2), { priorities: [1, 999] });
  await assert.rejects(f.analyze('选两张', { reviewMode: 'fine' }), /重点组/);
  assert.equal(f.calls.length, 2);
  assert.equal(f.images.length, 1);
  assert.deepEqual(f.tables.tasks, {});
  await assert.rejects(f.analyze('选两张', { reviewMode: 'fine', withImages: false }), /需要查看缩略图/);
  await assert.rejects(f.analyze('选两张', { reviewMode: 'invalid' }), /选片方式/);
  assert.equal(f.calls.length, 2);
});

test('invalid note batches cannot bind the wrong description to a photo', () => {
  for (const photos of [[note(1)], [note(1), note(1)], [note(1), note(3)], [note(1), [2, '', '', '', '', '']],
    [note(1), [2, {}, 'x', 'x', 'x', 'x']], [note(1), [2, 'x'.repeat(90), '', '', '', '']]]) {
    assert.throws(() => parseNotes({ photos }, 2), /这一批没有保存/);
  }
});

test('retry after malformed output sends only the remaining batch and commits no partial task', async t => {
  const f = await setup(t, NOTE_BATCH + 1);
  f.answers.push(notes(NOTE_BATCH), { photos: [] });
  await assert.rejects(f.analyze('第一次', { reviewMode: 'full' }), /这一批没有保存/);
  assert.equal(Object.keys(f.tables.tasks).length, 0);
  assert.equal((await f.plan()).uploadIds.length, 1);
  f.answers.push(notes(1), { summary: 'done', suggestions: [item(1)] });
  const result = await f.analyze('重试', { reviewMode: 'full' });
  assert.deepEqual([result.reused, result.inspected], [NOTE_BATCH, 1]);
  assert.equal(f.calls.at(-1).index.photos.length, NOTE_BATCH + 1);
  assert.ok(f.calls.at(-1).index.fieldsInValuesOrder.includes('visualNote'));
});

test('overlapping tasks only describe each image once and clearing during a request discards late results', async () => {
  let calls = 0;
  const reset = Promise.withResolvers();
  const index = createVisualIndex({ modelKey: () => 'm', async describePhotos() {
    calls++; await reset.promise; return notes(6);
  } });
  const run = () => index.run(sample, { model: 'm', uploadIds: sample.index.map(r => r.assetId) },
    { rows: sample.index, demo: true, withImages: true, signal: new AbortController().signal }, async () => ({}));
  const a = run(), b = run();
  reset.resolve();
  const results = await Promise.all([a, b]);
  assert.equal(calls, 1);
  assert.deepEqual(results.map(r => r.reused), [0, 6]);
  index.clear();
  const late = run();
  index.clear();
  await assert.rejects(late, { name: 'AbortError' });
  assert.deepEqual(index.status(sample).entries, []);
});
