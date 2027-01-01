import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { createPhotoBackend } from '../src/host/backend.js';
import { sample } from '../src/shared/sample.js';
import { editableSlots, selectedIn, taskIntent, taskVersion } from '../src/shared/tasks.js';
import { TASK_METHODS } from '../src/host/tasks.js';

const user = { caller: 'user' };
const ids = sample.index.map(row => row.assetId);
const items = (...indices) => indices.map(i => ({ assetId: ids[i], reason: 'Photo ' + i }));
const suggestion = (...indices) => ({ summary: 'Proposal', model: 'stub', inspected: 0, items: items(...indices) });

function fixture(options = {}) {
  const tables = { tasks: {}, marks: {}, reviews: {} };
  const store = {
    async loadAll() { return { tables: structuredClone(tables) }; },
    async putRecord(table, key, value) { tables[table][key] = structuredClone(value); },
  };
  const create = () => createPhotoBackend({ store, ...options });
  let backend = create();
  const send = (args, as = user) => backend.dispatch({ scanId: 'sample', ...args }, as);
  const change = async (task, method, args, as) => (await send({
    method, taskId: task.id, revision: task.revision, ...args,
  }, as)).task;
  const list = async (scanId = 'sample') => (await send({ method: 'listTasks', scanId })).tasks;
  const scan = selected => send({ method: 'scan', path: selected, confirmed: true });
  const restart = async () => { await backend.close(); backend = create(); };
  return { send, change, list, scan, restart, tables, store, close: () => backend.close() };
}

await test('saving a new manual set is atomic and keeps the remaining candidates for later replacements', async t => {
  const f = fixture();
  t.after(f.close);
  const args = { method: 'createTask', name: 'Postcards', count: 2, useSelection: true, assetIds: ids.slice(0, 5) };
  for (const initialPicks of [[ids[1]], [ids[0], ids[0]], [ids[0], ids[5]], [ids[1], ids[2], ids[3]]]) {
    await assert.rejects(f.send({ ...args, initialPicks }), { code: 'INVALID_TASK' });
  }
  assert.deepEqual(f.tables.tasks, {});
  const initialPicks = [ids[3], ids[0]];
  const { task } = await f.send({ ...args, initialPicks });
  assert.deepEqual(taskVersion(task).items.map(x => x.assetId), initialPicks);
  assert.deepEqual(task.assetIds, args.assetIds);
  assert.equal(task.confirmedId, null);
  const revised = await f.change(task, 'saveTaskSelection', { assetIds: [ids[3], ids[1]] });
  assert.equal(revised.versions.length, 2);
  assert.deepEqual(f.tables.marks, {});
});

await test('same photos can be confirmed in independent tasks, with a separate branch and saved discussion', async t => {
  const f = fixture({ selectPhotos: async input => input.discussing
    ? { ...suggestion(1, 4), summary: 'Explanation only' } : suggestion(2, 5) });
  t.after(f.close);
  const [first, raw, print] = await f.list();
  assert.equal(first.confirmedId, first.currentId);
  assert.deepEqual(f.tables.tasks, {}, 'opening examples never writes');
  assert.equal(selectedIn(await f.list(), ids[2]).length, 2);
  const alt = await f.change(first, 'suggestTask', { request: '留白多一点', slot: 1, pinIds: [ids[2]] });
  assert.equal(alt.confirmedId, first.confirmedId);
  assert.notEqual(alt.currentId, alt.confirmedId);
  assert.deepEqual(alt.lockedIds, [ids[2]]);
  assert.equal(taskVersion(alt).parentId, first.currentId);
  assert.equal(taskVersion(alt).items[0].reason, '');
  assert.deepEqual(selectedIn([alt], ids[3]).map(link => [link.confirmed, link.current]), [[true, false]]);
  assert.deepEqual(selectedIn([alt], ids[5]).map(link => [link.confirmed, link.current]), [[false, true]]);
  const discussed = await f.change(alt, 'suggestTask', { request: '为什么？', discuss: true });
  assert.equal(discussed.currentId, alt.currentId);
  assert.equal(discussed.confirmedId, first.confirmedId);
  assert.deepEqual(taskVersion(discussed).items, taskVersion(alt).items);
  assert.equal(taskVersion(discussed).discussion[0].summary, 'Explanation only');
  const approved = await f.change(discussed, 'confirmTask', { versionId: discussed.currentId });
  const rawDone = await f.change(raw, 'confirmTask', { versionId: raw.currentId });
  assert.equal(rawDone.confirmedId, raw.currentId);
  const rewind = await f.change(approved, 'selectTaskVersion', { versionId: first.currentId });
  const branch = await f.change(rewind, 'saveTaskSelection', { assetIds: [ids[2], ids[0]] });
  assert.equal(branch.confirmedId, approved.currentId);
  assert.equal(taskVersion(branch).parentId, first.currentId);
  assert.equal(taskVersion(branch).number, 3);
  await f.restart();
  assert.deepEqual(await f.list(), [branch, rawDone, print]);
  assert.equal(Object.keys(f.tables.tasks).length, 2);
  assert.deepEqual([f.tables.marks, f.tables.reviews], [{}, {}]);
});

await test('liking the same photo in two tasks and undoing one like persists without locking, marking or confirming', async t => {
  const f = fixture();
  t.after(f.close);
  const [share, raw] = await f.list();
  const assetId = ids[2];
  for (const args of [{ assetId: ids[0], liked: true }, { assetId, liked: 'false' }]) {
    await assert.rejects(f.change(share, 'setTaskLike', args), { code: 'INVALID_TASK' });
  }
  const liked = await f.change(share, 'setTaskLike', { assetId, liked: true });
  assert.deepEqual(liked, { ...share, revision: share.revision + 1, likedIds: [assetId] });
  assert.deepEqual((await f.list())[1], raw);
  await assert.rejects(f.change(share, 'setTaskLike', { assetId, liked: false }), { code: 'TASK_CONFLICT' });
  const alsoLiked = await f.change(raw, 'setTaskLike', { assetId, liked: true });
  assert.deepEqual(alsoLiked, { ...raw, revision: raw.revision + 1, likedIds: [assetId] });
  await f.restart();
  assert.deepEqual((await f.list()).slice(0, 2), [liked, alsoLiked]);
  const undone = await f.change(liked, 'setTaskLike', { assetId, liked: false });
  assert.deepEqual(undone, { ...liked, revision: liked.revision + 1, likedIds: [] });
  await f.restart();
  assert.deepEqual((await f.list()).slice(0, 2), [undone, alsoLiked]);
  assert.deepEqual([f.tables.marks, f.tables.reviews], [{}, {}]);
});

await test('narrowing and discussion expose only current picks and enforce locks without shrinking the task source', async t => {
  let response;
  const calls = [];
  const f = fixture({ selectPhotos: async ({ rows, readPreview, discussing, editable }) => {
    const offered = rows.map(row => row.assetId);
    calls.push({ offered, discussing, editable });
    for (const id of ids.filter(id => !offered.includes(id))) {
      assert.throws(() => readPreview(id), { code: 'INVALID_TASK' });
    }
    return response;
  } });
  t.after(f.close);
  const [share] = await f.list();
  const current = [ids[5], ids[2], ids[4], ids[1]];
  const four = await f.change(share, 'saveTaskSelection', { count: 4, assetIds: current });
  const narrow = { request: '从这四张里选两张', fromCurrent: true, count: 2, withImages: true, pinIds: [ids[5]] };
  for (const invalid of [{ count: 5 }, { count: 4, slot: 1 }, { pinIds: [ids[4]] }]) {
    await assert.rejects(f.change(four, 'suggestTask', { ...narrow, ...invalid }), { code: 'INVALID_TASK' });
  }
  assert.equal(calls.length, 0);
  for (const bad of [suggestion(5, 3), suggestion(2, 5)]) {
    response = bad;
    await assert.rejects(f.change(four, 'suggestTask', narrow), { code: 'INVALID_TASK' });
  }
  assert.deepEqual((await f.list())[0], four, 'a rejected proposal must not commit its pins or resize the version');
  response = suggestion(5, 4);
  const two = await f.change(four, 'suggestTask', narrow);
  assert.equal(calls.length, 3);
  for (const call of calls) assert.deepEqual(call, { offered: current, discussing: false, editable: [1] });
  assert.deepEqual(two.lockedIds, [ids[5]]);
  assert.equal(two.count, 2);
  assert.deepEqual(two.assetIds, share.assetIds);
  assert.equal(two.confirmedId, share.confirmedId);
  assert.equal(taskVersion(two).fromCurrent, true);
  assert.deepEqual(taskVersion(two).items.map(item => item.assetId), [ids[5], ids[4]]);
  response = { ...suggestion(0, 3), summary: '这组的色调更统一。' };
  const discussed = await f.change(two, 'suggestTask', { request: '为什么选这两张？', discuss: true, withImages: true });
  assert.deepEqual(calls.at(-1), { offered: [ids[5], ids[4]], discussing: true, editable: [1] });
  assert.equal(discussed.currentId, two.currentId);
  assert.deepEqual(taskVersion(discussed).items, taskVersion(two).items);
  const [note] = taskVersion(discussed).discussion;
  assert.equal(note.summary, response.summary);
  assert.equal(note.fromCurrent, true);
  assert.equal(note.items, undefined);
});

await test('scope, RAW restriction, duplicates, ownership, locks, task revisions and failed saves are enforced by Host', async t => {
  let response = suggestion(2, 5);
  const f = fixture({ selectPhotos: async () => response });
  t.after(f.close);
  for (const method of TASK_METHODS) await assert.rejects(f.send({ method }, { caller: 'agent' }), { code: 'FORBIDDEN' });
  const [share] = await f.list();
  const create = { method: 'createTask', name: '印刷', count: 2, rawOnly: true, assetIds: ids.slice(0, 3) };
  const { task } = await f.send(create);
  assert.deepEqual(task.assetIds, [ids[0], ids[2]]);
  assert.equal(task.versions.length, 0);
  for (const option of [{ discuss: true }, { fromCurrent: true }]) {
    await assert.rejects(f.change(task, 'suggestTask', { ...option, request: '看当前版本' }), { code: 'INVALID_TASK' });
  }
  await assert.rejects(f.send({ ...create, name: ' 印刷 ' }), { code: 'INVALID_TASK' });
  for (const count of [0, 3, 1.1, '1']) await assert.rejects(f.send({ ...create, name: '其他', count }), { code: 'INVALID_TASK' });
  for (const assetIds of [[ids[2]], [ids[2], ids[2]], [ids[1], ids[2]], [ids[0], ids[4]]]) {
    await assert.rejects(f.change(task, 'saveTaskSelection', { assetIds }), { code: 'INVALID_TASK' });
  }
  const locked = await f.change(share, 'setTaskLocks', { lockedIds: [ids[2]] });
  await assert.rejects(f.change(share, 'confirmTask', { versionId: share.currentId }), { code: 'TASK_CONFLICT' });
  await assert.rejects(f.change(locked, 'setTaskLocks', { lockedIds: [ids[1]] }), { code: 'INVALID_TASK' });
  await assert.rejects(f.change(locked, 'saveTaskSelection', { assetIds: [ids[3], ids[2]] }), { code: 'INVALID_TASK' });
  await assert.rejects(f.change(locked, 'confirmTask', { versionId: task.id }), { code: 'INVALID_TASK' });
  await assert.rejects(f.change(locked, 'suggestTask', { slot: 0, request: 'change locked' }), { code: 'INVALID_TASK' });
  await assert.rejects(f.change(locked, 'suggestTask', { slot: -1, request: 'bad' }), { code: 'INVALID_TASK' });
  const trial = () => f.change(locked, 'suggestTask', { request: '换第二张', slot: 1 });
  for (const bad of [suggestion(0, 5), suggestion(2, 2), suggestion(2), suggestion(2, 999), { ...suggestion(2, 5), items: [items(2)[0], {}] }]) {
    response = bad;
    await assert.rejects(trial(), { code: 'INVALID_TASK' });
  }
  response = suggestion(2, 3);
  await assert.rejects(trial(), { code: 'UNCHANGED_SELECTION' });
  response = suggestion(2, 5);
  f.store.putRecord = async () => { throw new Error('storage unavailable'); };
  await assert.rejects(trial(), /storage unavailable/);
  assert.deepEqual((await f.list())[0], locked);
});

await test('a late, failed or cancelled model reply cannot overwrite edits or cross tasks', async t => {
  const pending = Promise.withResolvers(), started = Promise.withResolvers();
  const f = fixture({ selectPhotos: async () => { started.resolve(); return pending.promise; } });
  t.after(f.close);
  const [share, raw] = await f.list();
  const run = f.change(share, 'suggestTask', { request: '暖色' });
  await started.promise;
  await assert.rejects(f.change(share, 'suggestTask', { request: '再来' }), { code: 'BUSY' });
  const independent = await f.change(raw, 'confirmTask', { versionId: raw.currentId });
  const edited = await f.change(share, 'saveTaskSelection', { assetIds: ids.slice(0, 2) });
  pending.resolve(suggestion(2, 5));
  await assert.rejects(run, { code: 'TASK_CONFLICT' });
  assert.deepEqual((await f.list()).slice(0, 2), [edited, independent]);
  const controller = new AbortController();
  const aborting = fixture({ selectPhotos: async () => { controller.abort(); return suggestion(2, 5); } });
  t.after(aborting.close);
  await assert.rejects(aborting.change(share, 'suggestTask', { request: '取消', pinIds: [ids[2]] },
    { ...user, signal: controller.signal }), { name: 'AbortError' });
  assert.deepEqual((await aborting.list())[0], share);
});

await test('version size can grow, shrink and rewind without displacing a locked position', async t => {
  const f = fixture({ selectPhotos: async ({ editable }) => {
    assert.deepEqual(editable, [2]);
    return suggestion(2, 3, 5);
  } });
  t.after(f.close);
  const [first] = await f.list();
  const longer = await f.change(first, 'suggestTask', { count: 3, addOnly: true, request: '再加一张' });
  assert.equal(longer.count, 3);
  assert.equal(taskVersion(longer).items.length, 3);
  const locked = await f.change(longer, 'setTaskLocks', { lockedIds: [ids[5]] });
  await assert.rejects(f.change(locked, 'saveTaskSelection', { count: 1, assetIds: [ids[2]] }), { code: 'INVALID_TASK' });
  await assert.rejects(f.change(locked, 'selectTaskVersion', { versionId: first.currentId }), { code: 'INVALID_TASK' });
  const free = await f.change(locked, 'setTaskLocks', { lockedIds: [] });
  const shorter = await f.change(free, 'saveTaskSelection', { count: 1, assetIds: [ids[2]] });
  assert.equal(shorter.count, 1);
  const rewound = await f.change(shorter, 'selectTaskVersion', { versionId: first.currentId });
  assert.equal(rewound.count, 2);
  assert.equal(rewound.confirmedId, first.confirmedId);
  assert.deepEqual(editableSlots(rewound), [0, 1]);
});

await test('explicit edits and questions are distinguished from open-ended creative feedback', async t => {
  const f = fixture();
  t.after(f.close);
  const [task] = await f.list();
  assert.deepEqual(taskIntent(task, '为什么选这两张？'), { discuss: true });
  for (const request of ['从这十张里选六张', '从这10张里再挑6张', '从当前版本中选出六张', '从这一版里选六张', '从这十张中挑出六张']) {
    assert.deepEqual(taskIntent(task, request), { fromCurrent: true, count: 6 }, request);
  }
  assert.deepEqual(taskIntent(task, '从整批照片里选六张'), { count: 6 });
  assert.deepEqual(taskIntent(task, '精简到 1 张'), { fromCurrent: true, count: 1 });
  assert.deepEqual(taskIntent(task, '锁定第二张！'), { pinIds: [ids[3]], lockOnly: true });
  assert.deepEqual(taskIntent(task, '锁定第一张，从这两张里选一张'), { pinIds: [ids[2]], lockOnly: false, fromCurrent: true, count: 1 });
  assert.deepEqual(taskIntent(task, '保留第一张，只换第二张'), { pinIds: [ids[2]], lockOnly: false, slot: 1 });
  assert.deepEqual(taskIntent(task, '把第九张换成蓝色'), { missing: true });
  assert.deepEqual(taskIntent(task, '再加一张'), { count: 3, addOnly: true });
  assert.equal(taskIntent(task, '改成两张').count, 2);
  assert.equal(taskIntent(task, '少选一张').count, 1);
  assert.deepEqual(taskIntent(task, '色调明亮一点'), {});
  assert.deepEqual(taskIntent(task, '确认这版'), {});
});

await test('real directory fixtures recover on reauthorization and never reuse decisions for a replaced file', async t => {
  const parent = path.resolve('.photograph-host-tests');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'selection-'));
  const first = path.join(root, 'original'), second = path.join(root, 'same-names');
  const jpeg = await sharp({ create: { width: 1900, height: 800, channels: 3, background: '#bb6644' } }).jpeg().toBuffer();
  for (const dir of [first, second]) {
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, 'A.JPG'), jpeg);
    await fs.writeFile(path.join(dir, 'A.ARW'), 'synthetic');
    await fs.writeFile(path.join(dir, 'B.JPG'), jpeg);
    await fs.writeFile(path.join(dir, 'C.JPG'), jpeg);
    await fs.writeFile(path.join(dir, 'D.XMP'), 'orphan');
  }
  const requested = Promise.withResolvers(), release = Promise.withResolvers();
  const f = fixture({ allowRoot: root, paths: path, selectPhotos: async ({ rows, readPreview, demo, withImages, request }) => {
    assert.equal(demo, false);
    assert.ok(withImages);
    assert.equal(rows.length, 2);
    assert.throws(() => readPreview('not-in-task'), { code: 'INVALID_TASK' });
    const { size, dataUrl } = await readPreview(rows[0].assetId);
    assert.equal(size, 'thumbnail');
    assert.equal((await sharp(Buffer.from(dataUrl.split(',')[1], 'base64')).metadata()).width, 640);
    if (request === 'delayed') { requested.resolve(); await release.promise; }
    return { summary: 'Result', inspected: 1, model: 'offline', items: [{ assetId: rows[0].assetId, reason: 'A' }] };
  } });
  t.after(async () => {
    await f.close();
    // Only the unique fixture created by this test.
    if (path.dirname(root) === parent && path.basename(root).startsWith('selection-')) await fs.rm(root, { recursive: true, force: true });
  });
  const scan = await f.scan(first);
  const { scanId } = scan;
  assert.deepEqual(await f.list(scanId), []);
  const a = scan.index.find(r => r.pair === 'paired').assetId;
  const b = scan.index.find(r => r.name === 'B.JPG').assetId;
  const c = scan.index.find(r => r.name === 'C.JPG').assetId;
  const create = { method: 'createTask', scanId, name: '封面', count: 1 };
  const { task: cover } = await f.send({ ...create, assetIds: [a, b] });
  const { task: spread } = await f.send({ ...create, name: '跨页', count: 2 });
  assert.equal(spread.assetIds.length, 3, 'orphan XMP cannot enter a selection');
  const picks = await f.change(cover, 'suggestTask', { scanId, request: '候选', withImages: true });
  const result = await f.change(picks, 'confirmTask', { scanId, versionId: picks.currentId });
  const manual = await f.change(spread, 'saveTaskSelection', { scanId, assetIds: [a, c] });
  const spreadDone = await f.change(manual, 'confirmTask', { scanId, versionId: manual.currentId });
  assert.deepEqual((await f.send({ method: 'getMarks', scanId })).marks, {});
  assert.equal(JSON.stringify(f.tables.tasks).includes('data:image'), false);
  assert.equal(JSON.stringify(f.tables.tasks).includes('original\\\\'), false);
  await f.restart();
  await assert.rejects(f.list(scanId), { code: 'STALE_SCOPE' });
  const otherId = (await f.scan(second)).scanId;
  assert.deepEqual(await f.list(otherId), []);
  await assert.rejects(f.change(result, 'setTaskLocks', { scanId: otherId, lockedIds: [] }), { code: 'UNKNOWN_TASK' });
  const fresh = (await f.scan(first)).scanId;
  assert.deepEqual(await f.list(fresh), [result, spreadDone]);
  const late = f.change(result, 'suggestTask', { scanId: fresh, request: 'delayed', withImages: true });
  await requested.promise;
  await f.scan(second);
  release.resolve();
  await assert.rejects(late, { name: 'AbortError' });
  const active = (await f.scan(first)).scanId;
  await fs.writeFile(path.join(first, 'A.ARW'), 'changed original');
  await assert.rejects(f.change(result, 'saveTaskSelection', { scanId: active, assetIds: [a, b], count: 2 }), { code: 'FILE_CHANGED' });
  const next = (await f.scan(first)).scanId;
  const stale = await f.list(next);
  assert.ok(stale.every(task => task.stale));
  assert.equal(stale[0].confirmedId, result.confirmedId);
  assert.deepEqual(selectedIn(stale, a), []);
  await assert.rejects(f.change(stale[0], 'setTaskLocks', { scanId: next, lockedIds: [] }), { code: 'STALE_TASK' });
  assert.equal((await f.send({ ...create, scanId: next })).task.versions.length, 0);
  assert.deepEqual(await fs.readdir(first), ['A.ARW', 'A.JPG', 'B.JPG', 'C.JPG', 'D.XMP']);
});
