import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createPhotoBackend } from '../src/host/backend.js';
import { taskVersion } from '../src/shared/tasks.js';
import { sample } from '../src/shared/sample.js';

const user = { caller: 'user' };
const pick = (id, mark = 'candidate') => ({ assetId: id, reason: 'Reason for ' + id, suggestedMark: mark });
const request = '选两张家庭照片';
const analysis = { method: 'analyze', asTask: true, withImages: false, request };

// The directory and file identities are synthetic. Only the task and review code persists records.
async function setup(t, options = {}) {
  const folder = 'X:\\Fixtures\\shoot';
  const names = ['A.CR3', 'B.CR3', 'C.CR3', 'Other.CR3', 'A.XMP'];
  const times = new Map();
  const io = {
    async opendir() {
      return { async *[Symbol.asyncIterator]() { for (const name of names) yield { name }; }, async close() {} };
    },
    async realpath(file) { return file; },
    async lstat(file) {
      const name = path.win32.basename(file);
      return { isFile: () => names.includes(name), isDirectory: () => !names.includes(name), isSymbolicLink: () => false,
        dev: 1, ino: name, size: 100, nlink: 1, ctimeMs: 1, mtimeMs: times.get(name) ?? 1 };
    },
  };
  const tables = { reviews: {}, marks: {}, tasks: {} }, writes = [], calls = [];
  const store = {
    async loadAll() { return { tables: structuredClone(tables) }; },
    async putRecord(table, key, value) { writes.push(table); tables[table][key] = structuredClone(value); },
  };
  const create = () => createPhotoBackend({
    art: options.art,
    io, store, paths: path.win32, rawDecoder: null, allowRoot: 'X:\\Fixtures',
    async analyzePhotos(args) {
      calls.push(args);
      const first = args.rows[0].assetId;
      return { title: '家庭时光', summary: '结果', model: 'offline', inspected: args.withImages ? args.rows.length : 0,
        items: [pick(first)], ...await options.reply?.(args) };
    },
    selectPhotos: options.selectPhotos ?? (() => assert.fail('do not ask the model to repeat an existing pick')),
  });
  let host = create(), scanId;
  t.after(() => host.close());
  const send = (payload, actor = user) => host.dispatch({ scanId, ...payload }, actor);
  async function scan() {
    const result = await send({ method: 'scan', path: folder, confirmed: true });
    scanId = result.scanId;
    return result;
  }
  const first = await scan();
  return {
    send, scan, calls, writes, store, tables,
    id: name => first.index.find(item => item.name === name).assetId,
    replace: name => times.set(name, 2),
    async restart() { await host.close(); host = create(); await scan(); },
  };
}

await test('RAW batch sync and undo each commit once and a failed write never exposes a partial batch', async t => {
  const f = await setup(t, { art: { version: '1.26.5', render() { assert.fail('no RAW rendering during sync'); } } });
  const ids = ['A.CR3', 'C.CR3', 'B.CR3'].map(f.id);
  const { task } = await f.send({ method: 'createTask', name: 'Test sync', assetIds: ids, count: 3, useSelection: true });
  const batch = { method: 'syncPhotoEdits', taskId: task.id, versionId: task.currentId, revision: task.revision,
    assetId: ids[0], targetIds: ids.slice(1), settings: { highlights: -45 }, fields: ['highlights'] };
  const write = f.store.putRecord;
  const failWrite = async () => { throw new Error('disk full'); };
  const snapshot = async () => (await f.send({ method: 'listTasks' })).tasks[0];
  f.store.putRecord = failWrite;
  await assert.rejects(f.send(batch), /disk full/);
  assert.deepEqual(await snapshot(), task);
  f.store.putRecord = write;
  const start = f.writes.length;
  const { task: synced } = await f.send(batch);
  assert.equal(f.writes.length, start + 1);
  assert.deepEqual(synced.lastSync.ids, ids.slice(1));
  assert.equal(synced.photoEdits[ids[1]].savedEngine, 'art');
  assert.equal(synced.photoEdits[ids[2]].saved.highlights, -45);
  const undo = { method: 'undoPhotoSync', taskId: task.id, versionId: task.currentId, revision: synced.revision, syncId: synced.lastSync.id };
  f.store.putRecord = failWrite;
  await assert.rejects(f.send(undo), /disk full/);
  assert.deepEqual(await snapshot(), synced);
  f.store.putRecord = write;
  assert.equal((await f.send(undo)).task.photoEdits, undefined);
  assert.equal(f.writes.length, start + 2);
  assert.equal(f.calls.length, 0);
});

await test('a gallery set is one ordered draft with no implicit approval, AI call or empty task', async t => {
  const f = await setup(t);
  const ids = ['C.CR3', 'A.CR3'].map(f.id);
  const request = { method: 'createTask', useSelection: true, name: 'Post', count: 2, assetIds: ids, withImages: false };
  await assert.rejects(f.send({ ...request, count: 1 }), { code: 'INVALID_TASK' });
  await assert.rejects(f.send({ ...request, assetIds: [ids[0], ids[0]] }), { code: 'INVALID_TASK' });
  assert.equal((await f.send({ method: 'listTasks' })).tasks.length, 0);
  const { task } = await f.send(request);
  assert.deepEqual(taskVersion(task).items.map(item => item.assetId), ids);
  assert.equal(taskVersion(task).source, 'user');
  assert.equal(task.confirmedId, null);
  assert.equal(task.withImages, false);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.writes, ['tasks']);
});

await test('a gallery answer persists one editable version, in model order, with no approval or second model call', async t => {
  const f = await setup(t, {
    reply: () => ({ items: [pick(c), pick(xmp), pick(a, 'keep'), pick(b, 'reject')] }),
    selectPhotos: async ({ rows, task }) => {
      assert.deepEqual(rows.map(r => r.assetId), task.assetIds);
      return { summary: '替换第二张', model: 'offline', inspected: 0, items: [pick(c), pick(b)] };
    },
  });
  const [a, b, c, xmp] = ['A.CR3', 'B.CR3', 'C.CR3', 'A.XMP'].map(f.id);
  const result = await f.send({ ...analysis, assetIds: [a, b, c, xmp] });
  const { task } = result, first = taskVersion(task);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].readPreview, undefined);
  assert.equal(result.review, undefined);
  assert.deepEqual(f.writes, ['tasks']);
  assert.deepEqual(task.assetIds, [a, b, c]);
  assert.equal(task.name, '家庭时光');
  assert.equal(task.goal, request);
  assert.equal(task.count, 2);
  assert.equal(task.confirmedId, null);
  assert.equal(task.versions.length, 1);
  assert.equal(first.source, 'ai');
  assert.equal(first.request, request);
  assert.equal(first.summary, '结果');
  assert.equal(first.model, 'offline');
  assert.equal(first.inspected, 0);
  assert.equal(first.withImages, false);
  assert.equal(task.withImages, false);
  assert.deepEqual(first.items.map(item => item.assetId), [c, a]);
  assert.equal(first.items[0].reason, pick(c).reason);
  assert.deepEqual([f.tables.marks, f.tables.reviews], [{}, {}]);
  const approved = (await f.send({ method: 'confirmTask', taskId: task.id, revision: task.revision, versionId: first.id })).task;
  const edited = (await f.send({ method: 'suggestTask', taskId: task.id, revision: approved.revision, slot: 1, request: '只换第二张' })).task;
  assert.equal(edited.confirmedId, first.id);
  assert.equal(taskVersion(edited).parentId, first.id);
  assert.deepEqual(taskVersion(edited).items.map(item => item.assetId), [c, b]);
  const second = (await f.send({ ...analysis, assetIds: [a, b, c, xmp] })).task;
  assert.notEqual(second.name, task.name);
  assert.notEqual(second.id, task.id);
  await f.restart();
  assert.deepEqual((await f.send({ method: 'listTasks' })).tasks, [edited, second]);
});

await test('analysis preserves filters and image consent, answers ordinary questions and rejects fabricated picks', async t => {
  let reply;
  const f = await setup(t, { reply: () => reply });
  const ask = { ...analysis, scanId: 'sample', filters: { camera: 'Sony α7 IV' }, withImages: true };
  await assert.rejects(f.send(ask, { caller: 'agent' }), { code: 'FORBIDDEN' });
  await assert.rejects(f.send({ ...ask, asTask: 'true' }), { code: 'INVALID_REQUEST' });
  assert.equal(f.calls.length, 0);
  reply = { title: '', items: [] };
  const { coverage, ...answer } = await f.send(ask);
  assert.deepEqual(answer, { count: 3, summary: '结果', model: 'offline', inspected: 3 });
  assert.equal(coverage.mode, 'quick');
  assert.equal(coverage.considered, 3);
  const id = sample.index[1].assetId;
  for (const items of [[pick(sample.index[5].assetId)], [pick(id), pick(id)], [{ assetId: id, reason: '' }], [null]]) {
    reply = { items };
    await assert.rejects(f.send(ask), { code: 'INVALID_TASK' });
  }
  reply = { items: [pick(id, 'reject')] };
  assert.equal((await f.send(ask)).review.status, 'pending');
  assert.deepEqual(f.writes, []);
  reply = { title: '', items: [pick(id)] };
  const { task } = await f.send(ask);
  assert.equal(task.name, request);
  assert.deepEqual(task.assetIds, f.calls.at(-1).rows.map(r => r.assetId));
  assert.equal(taskVersion(task).withImages, true);
  assert.equal(taskVersion(task).inspected, 3);
  assert.equal(taskVersion(task).items[0].assetId, id);
  const { review } = await f.send({ ...ask, asTask: false });
  const converted = await f.send({ method: 'taskFromReview', scanId: 'sample', reviewId: review.id });
  assert.deepEqual(converted.task.assetIds, [id]);
  assert.equal(taskVersion(converted.task).withImages, false);
  const manual = (await f.send({ method: 'saveTaskSelection', scanId: 'sample', taskId: task.id,
    revision: task.revision, assetIds: [sample.index[0].assetId] })).task;
  assert.equal(manual.withImages, true);
  assert.equal(converted.task.withImages, false);
  reply = { items: [] };
  await f.send({ method: 'analyze', request, assetIds: [f.id('A.CR3')] });
  await assert.rejects(f.calls.at(-1).readPreview(f.id('Other.CR3')), { code: 'INVALID_REQUEST' });
});

await test('legacy AI reviews clone only their eligible picks once, without changing review or mark state', async t => {
  const f = await setup(t, { reply: () => ({ items: [pick(a), pick(b, 'reject')] }) });
  const a = f.id('A.CR3'), b = f.id('B.CR3');
  const result = await f.send({ method: 'analyze', request, withImages: false });
  assert.equal(result.task, undefined);
  const reviewId = result.review.id;
  await f.send({ method: 'resolveReview', reviewId, decision: 'accepted' });
  const before = structuredClone(f.tables.reviews);
  const convert = { method: 'taskFromReview', reviewId, assetIds: [a, b], withImages: true };
  await assert.rejects(f.send(convert, { caller: 'agent' }), { code: 'FORBIDDEN' });
  const [{ task }, repeat] = await Promise.all([f.send(convert), f.send(convert)]);
  assert.deepEqual(task, repeat.task);
  assert.equal(task.reviewId, reviewId);
  assert.deepEqual(task.assetIds, [a]);
  assert.deepEqual(taskVersion(task).items.map(x => x.assetId), [a]);
  assert.equal(taskVersion(task).withImages, false);
  assert.equal(task.confirmedId, null);
  assert.equal(f.calls.length, 1);
  assert.equal(f.writes.filter(table => table === 'tasks').length, 1);
  assert.deepEqual(f.tables.reviews, before);
  assert.deepEqual(f.tables.marks, {});
  await f.restart();
  assert.deepEqual((await f.send(convert)).task, task);
  const manual = await f.send({ method: 'propose', items: [{ assetId: a, reason: 'manual' }] });
  await assert.rejects(f.send({ ...convert, reviewId: manual.review.id }), { code: 'UNKNOWN_REVIEW' });
  await assert.rejects(f.send({ ...convert, reviewId: 'invented' }), { code: 'UNKNOWN_REVIEW' });
  f.replace('A.CR3');
  await assert.rejects(f.send(convert), { code: 'FILE_CHANGED' });
  await f.scan();
  await assert.rejects(f.send(convert), { code: 'STALE_REVIEW' });
});

await test('cancellation, changing scope, file substitution or failed initial save leave no partial task', async t => {
  let effect;
  const f = await setup(t, { reply: async () => { await effect?.(); } });
  const abort = new AbortController();
  effect = () => abort.abort();
  await assert.rejects(f.send(analysis, { ...user, signal: abort.signal }), { name: 'AbortError' });
  effect = () => f.scan();
  await assert.rejects(f.send(analysis), { name: 'AbortError' });
  effect = () => f.replace('C.CR3');
  await assert.rejects(f.send(analysis), { code: 'FILE_CHANGED' });
  assert.deepEqual(f.writes, []);
  await f.scan();
  effect = undefined;
  f.store.putRecord = async () => { throw new Error('cannot persist'); };
  await assert.rejects(f.send(analysis), /cannot persist/);
  assert.deepEqual((await f.send({ method: 'listTasks' })).tasks, []);
  assert.deepEqual(f.tables, { tasks: {}, reviews: {}, marks: {} });
});
