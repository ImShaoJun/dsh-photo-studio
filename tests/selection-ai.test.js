import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createPhotoBackend } from '../src/host/backend.js';
import { analyzePhotos, selectPhotos } from '../src/host/analysis.js';
import { sample } from '../src/shared/sample.js';
import { AI_BATCH_SIZE, taskVersion, replacementRange } from '../src/shared/tasks.js';

function harness() {
  const calls = [], images = [], tasks = {}, replies = [];
  const state = { modalities: ['text', 'image'] };
  const model = { provider: 'fixture', model: 'test-visual-model' };
  const services = {
    agentDefaultModel: { currentSelection: () => model },
    attachments: { async saveImages(files) {
      return files.map(file => {
        assert.equal(file.mediaType, 'image/jpeg');
        assert.ok(Buffer.isBuffer(file.data));
        images.push(file.data);
        return { attachmentId: 'stored-' + images.length, mediaType: file.mediaType };
      });
    } },
    llm: { async prepareCall(route, signal) {
      assert.deepEqual(route, model);
      assert.ok(signal);
      return {
        config: { model: route.model }, inputModalities: state.modalities,
        async *stream(args) {
          const content = args.messages[0].content;
          calls.push({ ...args, content, index: JSON.parse(content[0].text) });
          const answer = replies.shift();
          const reply = typeof answer === 'function' ? answer(calls.at(-1).index) : answer;
          assert.ok(reply);
          yield { type: 'block-end', index: 0, block: { type: 'thinking', text: 'private' } };
          yield { type: 'block-end', index: 1, block: { type: 'text', text: typeof reply === 'string' ? reply : JSON.stringify(reply) } };
          yield { type: 'finish', reason: { kind: state.finish ?? 'stop' } };
        },
      };
    } },
  };
  const ctx = { get: name => services[name] };
  const store = {
    async loadAll() { return { tables: { tasks: structuredClone(tasks) } }; },
    async putRecord(table, id, record) { assert.equal(table, 'tasks'); tasks[id] = structuredClone(record); },
  };
  const backend = createPhotoBackend({ store, selectPhotos: options => selectPhotos(ctx, options) });
  const call = args => backend.dispatch({ scanId: sample.scanId, ...args }, { caller: 'user' });
  const first = async () => (await call({ method: 'listTasks' })).tasks[0];
  const run = async (task, args) => (await call({
    method: 'suggestTask', taskId: task.id, revision: task.revision, request: '再换一张', ...args,
  })).task;
  return { calls, images, tasks, replies, state, first, run, call, ctx, close: () => backend.close() };
}
const pick = (...photos) => ({ summary: '海边的两种光线', choices: photos.map(photo => ({ photo, reason: '照片 ' + photo })) });

await test('discussion can reference exactly the opted-in previous pick and never changes the set', async t => {
  const h = harness();
  t.after(h.close);
  const first = await h.first();
  h.replies.push(pick(6), { summary: 'Use the sailboat.' }, { summary: 'Agreed.' });
  const draft = await h.run(first, { slot: 1 });
  for (const args of [{ previousSlot: 1 }, { previousSlot: 0, discuss: true }, { previousSlot: 9, discuss: true }]) {
    await assert.rejects(h.run(draft, args), { code: 'INVALID_TASK' });
  }
  assert.equal(h.calls.length, 1);
  const reply = await h.run(draft, { discuss: true, request: 'Compare the two', previousSlot: 1, withImages: true });
  assert.deepEqual(h.calls[1].index.previousPick, { position: 2, photo: 3 });
  assert.deepEqual(h.calls[1].index.current.photosInOrder, [1, 2]);
  assert.equal(h.calls[1].index.photos.length, 3);
  const next = await h.run(reply, { discuss: true, request: 'And the order?', withImages: true });
  assert.equal(h.calls[2].index.previousPick, undefined);
  assert.equal(h.calls[2].index.photos.length, 2);
  assert.equal(next.currentId, draft.currentId);
  assert.equal(next.confirmedId, first.currentId);
  assert.equal(next.versions.length, 2);
});

await test('two DSH calls use only the sample contact sheet and the correct task history, never overwrite approval', async t => {
  const h = harness();
  t.after(h.close);
  const initial = await h.first();
  h.replies.push('\x60\x60\x60json\n' + JSON.stringify(pick(6)) + '\n\x60\x60\x60', pick(2));
  const draft = await h.run(initial, { slot: 1, request: '保留灯塔，另一张留白多一点', preference: '保留自然光', pinIds: [initial.assetIds[2]], withImages: true });
  const next = await h.run(draft, { request: '第二张换成有动感的近景', withImages: true });
  assert.equal(next.confirmedId, initial.currentId);
  assert.equal(h.calls[0].index.stylePreference, '保留自然光');
  assert.equal('stylePreference' in h.calls[1].index, false);
  assert.equal(next.versions.length, 3);
  assert.deepEqual(next.lockedIds, [initial.assetIds[2]]);
  assert.equal(taskVersion(next).model, 'test-visual-model');
  assert.equal(taskVersion(next).inspected, 6);
  assert.deepEqual(taskVersion(next).items.map(it => it.assetId), [initial.assetIds[2], initial.assetIds[1]]);
  assert.equal(h.calls.length, 2);
  assert.equal(h.images.length, 2);
  assert.ok(h.images[0].equals(h.images[1]));
  const meta = await sharp(h.images[0]).metadata();
  assert.deepEqual([meta.width, meta.height, meta.exif], [1280, 512, undefined]);
  for (const { content, index, messages } of h.calls) {
    assert.equal(messages.length, 1);
    assert.deepEqual(content.map(it => it.type), ['text', 'text', 'image']);
    assert.match(content[1].text, /1, 2, 3, 4, 5, 6/);
    assert.deepEqual(index.editablePositions, [2]);
    assert.equal(index.requiredChoices, 1);
    assert.deepEqual(index.fixed, [{ position: 1, photo: 3 }]);
    assert.deepEqual(index.photosWithThumbnails, [1, 2, 3, 4, 5, 6]);
    assert.equal(index.photos[2].sampleCaption, '雾中的灯塔');
    assert.equal(index.confirmed.version, 1);
    assert.doesNotMatch(content[0].text, /sample:|sample-share|scanId|albumKey|精修|海报|attachmentId|data:image/);
  }
  assert.deepEqual(h.calls[1].index.current.photosInOrder, [3, 6]);
  assert.equal(h.calls[1].index.current.request, '保留灯塔，另一张留白多一点');
  assert.equal(h.calls[1].index.recentVersions[0].version, 1);
  assert.doesNotMatch(JSON.stringify(h.tasks), /data:image|stored-1|private/);
});

await test('index only stays text only, discussion persists with its version, and restricted sources are renumbered', async t => {
  const h = harness();
  t.after(h.close);
  const task = (await h.call({ method: 'createTask', name: 'RAW pair', count: 2, rawOnly: true })).task;
  h.state.modalities = ['text'];
  await assert.rejects(h.run(task, { withImages: true }), /仅支持文本/);
  assert.deepEqual(h.calls, []);
  h.replies.push(pick(2, 4), { summary: '保留的照片都有 RAW 文件。' }, pick(1, 4));
  const first = await h.run(task, { request: '按相机选' });
  const answer = await h.run(first, { discuss: true, request: '为什么？' });
  const revised = await h.run(answer, { request: '再换一组' });
  assert.equal(revised.confirmedId, null);
  assert.equal(revised.versions.length, 2);
  assert.equal(taskVersion(answer).discussion.length, 1);
  assert.deepEqual(h.calls[2].index.discussion, [{ request: '为什么？', summary: '保留的照片都有 RAW 文件。' }]);
  assert.equal(h.calls[1].index.requiredChoices, 0);
  assert.equal(h.calls[0].index.photos.length, 4);
  assert.deepEqual(h.calls[0].index.photos.map(it => it.photo), [1, 2, 3, 4]);
  assert.equal(taskVersion(first).items[1].name, 'IMG_0546.JPG');
  assert.deepEqual(h.images, []);
  assert.ok(h.calls.every(it => it.content.length === 1 && it.index.photosWithThumbnails.length === 0));
});

await test('invalid, duplicate, fixed, out-of-range, incomplete or interrupted DSH results create no versions or locks', async t => {
  const h = harness();
  t.after(h.close);
  const task = await h.first();
  for (const invalid of [pick(1, 2), pick(3), pick(0), pick(9), pick('2'), 'plain text', '{', { ...pick(2), summary: '' },
    { summary: 'no reason', choices: [{ photo: 2 }] }]) {
    h.replies.push(invalid);
    await assert.rejects(h.run(task, { slot: 1, pinIds: [task.assetIds[2]] }));
  }
  h.replies.push(pick(1, 1));
  await assert.rejects(h.run(task), /重复/);
  h.state.finish = 'length';
  h.replies.push(pick(1, 2));
  await assert.rejects(h.run(task), /未完成/);
  assert.deepEqual(h.tasks, {});
  assert.deepEqual(await h.first(), task);
});

await test('the image adapter reads only eligible thumbnails, with no file paths or persistent identifiers', async t => {
  const h = harness();
  t.after(h.close);
  const rows = sample.index.slice(0, 3).map((row, i) => ({
    ...row, hasPreview: i === 1, path: 'hidden folder', files: [{ name: row.name, path: 'hidden folder', id: 'private-id' }],
  }));
  const id = rows[1].assetId;
  const data = await sharp({ create: { width: 40, height: 25, channels: 3, background: '#cc7755' } }).jpeg().toBuffer();
  const reads = [];
  h.replies.push(pick(2));
  const result = await selectPhotos(h.ctx, {
    request: '挑一张', signal: new AbortController().signal, rows, withImages: true, demo: false,
    task: { count: 1, assetIds: rows.map(it => it.assetId), name: 'Task', goal: 'Goal', versions: [], lockedIds: [] },
    readPreview: async assetId => {
      reads.push(assetId);
      return { size: 'thumbnail', mime: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,' + data.toString('base64') };
    },
  });
  assert.deepEqual(reads, [id]);
  assert.equal(result.items[0].assetId, id);
  assert.equal(result.inspected, 1);
  assert.deepEqual(h.calls[0].index.photosWithThumbnails, [2]);
  assert.doesNotMatch(h.calls[0].content[0].text, /hidden folder|private-id|sample:|sampleCaption|data:image/);
  assert.ok(h.images[0].equals(data));
});

function largeShoot(size) {
  return Array.from({ length: size }, (_, i) => ({
    assetId: 'internal-' + i, name: 'P' + (i + 1) + '.RW2', pair: 'raw-only', files: [], hasPreview: true,
    capturedAt: i < size - 1 ? '2026-04-25T00:00:00' : '2026-11-29T00:00:00', camera: 'Synthetic Camera',
  }));
}
const batchResult = (...candidates) => ({ summary: '初选完成', candidates });

await test('gallery drafts keep model order and a concise title, while metadata shares common fields and omits duplicates', async t => {
  const h = harness();
  t.after(h.close);
  const rows = largeShoot(2).map((row, i) => ({
    ...row, mark: 'unmarked', files: [{ name: row.name }, ...(i ? [{ name: 'P2.JPG' }] : [])],
    metadata: { capturedAt: row.capturedAt, make: 'Synthetic', model: row.camera, lens: 'Prime 35', iso: i ? 800 : 100,
      focalLengthMm: 35, aperture: 2.8, exposureSeconds: 1 / 500, timeOffset: i ? null : '+08:00', gps: 'private' },
  }));
  const options = { rows, withImages: false, signal: new AbortController().signal };
  h.replies.push({ title: '  暮春\n 海边  ', summary: '按时间倒序', suggestions: [
    { photo: 2, reason: '较晚' }, { photo: 1, reason: '较早' },
  ] }, { title: '无关标题', summary: '两张。', suggestions: [] });
  const draft = await analyzePhotos(h.ctx, { ...options, request: '选两张' });
  assert.equal(draft.title, '暮春 海边');
  assert.deepEqual(draft.items.map(item => item.name), ['P2.RW2', 'P1.RW2']);
  const { commonPhotoFields: common, photos } = h.calls[0].index;
  assert.deepEqual([common.camera, common.lens, common.focalLengthMm, common.aperture, common.exposureSeconds],
    ['Synthetic Camera', 'Prime 35', 35, 2.8, 1 / 500]);
  assert.deepEqual(photos.map(p => p.iso), [100, 800]);
  assert.deepEqual(photos.map(p => p.timeOffset), ['+08:00', undefined]);
  assert.deepEqual(photos.map(p => p.capturedAt), rows.map(row => row.capturedAt));
  assert.deepEqual(photos[1].companions, ['P2.JPG']);
  const text = h.calls[0].content[0].text;
  assert.equal(text.split('P1.RW2').length, 2);
  assert.equal(text.split('Synthetic Camera').length, 2);
  assert.doesNotMatch(text, /private|internal-/);
  const answer = await analyzePhotos(h.ctx, { ...options, request: '有几张？' });
  assert.equal(answer.title, undefined);
  assert.deepEqual(answer.items, []);
});

await test('questions about a reordered version use only its photos, reasons and available thumbnails in one call', async t => {
  const h = harness();
  t.after(h.close);
  const rows = largeShoot(2000);
  rows[118].hasPreview = false;
  const current = { id: 'v2', number: 2, source: 'ai', request: '选三张', summary: '海岸',
    items: [2000, 2, 119].map(n => ({ assetId: rows[n - 1].assetId, reason: 'Reason ' + n })) };
  const previous = { id: 'v1', number: 1, request: 'Old brief', summary: 'Old summary', items: [{ assetId: rows[99].assetId }] };
  const task = { name: '海报', goal: '三张', count: 3, currentId: current.id, confirmedId: previous.id,
    versions: [previous, current], lockedIds: [], likedIds: [rows[99].assetId, rows[1].assetId] };
  const data = await sharp({ create: { width: 32, height: 24, channels: 3, background: '#ccddee' } }).jpeg().toBuffer();
  const reads = [];
  h.replies.push({ summary: '第一张是开场。' });
  const answer = await selectPhotos(h.ctx, {
    task, rows, request: '为什么第一张排在最前面？', discussing: true, withImages: true, signal: new AbortController().signal,
    onProgress() { assert.fail('must not scan the rest of the album'); },
    async readPreview(id) {
      reads.push(id);
      return { size: 'thumbnail', mime: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,' + data.toString('base64') };
    },
  });
  assert.equal(h.calls.length, 1);
  const { index, content } = h.calls[0];
  assert.equal(answer.inspected, 2);
  assert.deepEqual(reads, [rows[1999].assetId, rows[1].assetId]);
  assert.deepEqual(index.photos.map(p => p.photo), [2000, 2, 119]);
  assert.deepEqual(index.current.photosInOrder, [2000, 2, 119]);
  assert.deepEqual(index.currentReasons, ['Reason 2000', 'Reason 2', 'Reason 119']);
  assert.deepEqual(index.likedPhotos, [2]);
  assert.deepEqual(index.photosWithThumbnails, [2000, 2]);
  assert.match(content[1].text, /2000, 2/);
  assert.doesNotMatch(content[0].text, /internal-|Old brief|Old summary|P100\.RW2/);
});

await test('reducing ten picks to six keeps locks, treats likes as a preference and omits other versions outside the pool', async t => {
  const h = harness();
  t.after(h.close);
  const album = largeShoot(14), rows = album.slice(0, 10);
  const current = { id: 'v2', number: 2, request: '十张', summary: '候选', items: rows.map(r => ({ assetId: r.assetId, reason: '候选' })) };
  const prior = { id: 'v1', number: 1, request: 'Outside', summary: 'Outside', items: [{ assetId: album[12].assetId }] };
  const task = { count: 6, name: '相册', goal: '成长记录', assetIds: album.map(row => row.assetId), versions: [prior, current],
    currentId: current.id, confirmedId: prior.id, lockedIds: [rows[0].assetId], likedIds: [rows[1].assetId, album[13].assetId] };
  h.replies.push(pick(4, 5, 6, 7, 9));
  const next = await selectPhotos(h.ctx, { task, rows, request: '从这十张里挑六张', withImages: false, signal: new AbortController().signal });
  const { index, content } = h.calls[0];
  assert.equal(index.confirmed, undefined);
  assert.deepEqual(index.recentVersions, []);
  assert.deepEqual(index.fixed, [{ position: 1, photo: 1 }]);
  assert.deepEqual(index.likedPhotos, [2]);
  assert.deepEqual(index.editablePositions, [2, 3, 4, 5, 6]);
  assert.deepEqual(next.items.map(item => item.assetId), [1, 4, 5, 6, 7, 9].map(n => rows[n - 1].assetId));
  assert.doesNotMatch(content[0].text, /Outside|internal-|P1[1-4]\.RW2/);
});

await test('the full 2,000-photo index is screened, refined and summarized using bounded global numbers', async t => {
  const h = harness();
  t.after(h.close);
  const rows = largeShoot(2000), progress = [];
  // Force the worst-case number of candidates. The final photo must survive both rounds.
  const screen = index => batchResult(...index.photos.slice(-20).map(p => p.photo));
  h.replies.push(...Array(20).fill(screen), { summary: '最后一张', suggestions: [{ photo: 2000, reason: '日期最晚' }] });
  const report = await analyzePhotos(h.ctx, {
    request: '找出日期最晚的一张', signal: new AbortController().signal, rows, withImages: false,
    readPreview: () => assert.fail('index only'), onProgress: note => progress.push(note),
  });
  assert.equal(h.calls.length, 21);
  assert.deepEqual(progress[0], { stage: 'initial', batch: 1, batches: 17 });
  assert.deepEqual(progress[17], { stage: 'refine', batch: 1, batches: 3 });
  assert.deepEqual(progress.at(-1), { stage: 'final', batch: 1, batches: 1 });
  assert.equal(report.inspected, 0);
  assert.equal(report.items[0].assetId, rows.at(-1).assetId);
  assert.deepEqual(h.calls.slice(0, 17).flatMap(c => c.index.photos.map(p => p.name)), rows.map(r => r.name));
  for (const { index, content } of h.calls) {
    assert.ok(index.photos.length <= AI_BATCH_SIZE);
    assert.equal(content.length, 1);
    assert.doesNotMatch(content[0].text, /internal-/);
  }
  const { coverage } = h.calls.at(-1).index;
  assert.deepEqual([coverage.firstDate, coverage.lastDate, coverage.total, coverage.observations.length],
    ['2026-04-25', '2026-11-29', 2000, 17]);
});

await test('visual replacement uses 3 contact sheets in one model call for a 1,403-photo task', async t => {
  const h = harness();
  t.after(h.close);
  const album = largeShoot(1403);
  const byId = new Map(album.map(row => [row.assetId, row]));
  const current = { id: 'v1', number: 1, source: 'ai', request: '一组', summary: '第一版',
    items: album.slice(0, 2).map(row => ({ assetId: row.assetId, reason: '第一版' })),
    shortlist: [album.at(-1).assetId] };
  const task = { name: '海报', goal: '选两张', count: 2, currentId: current.id, confirmedId: current.id,
    assetIds: [...byId.keys()], versions: [current], lockedIds: [current.items[0].assetId], likedIds: [] };
  const ids = replacementRange(task, 1, byId);
  const data = await sharp({ create: { width: 32, height: 24, channels: 3, background: '#775533' } }).jpeg().toBuffer();
  const reads = [];
  h.replies.push(pick(3));
  const answer = await selectPhotos(h.ctx, {
    task, slot: 1, request: '换掉第二张', signal: new AbortController().signal, rows: ids.map(id => byId.get(id)),
    withImages: true, readPreview: async id => {
      reads.push(id);
      return { size: 'thumbnail', mime: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,' + data.toString('base64') };
    },
  });
  assert.deepEqual(reads, ids);
  assert.equal(answer.inspected, 26);
  assert.equal(answer.items[1].assetId, album.at(-1).assetId);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].index.photos.length, 26);
  assert.equal(h.images.length, 3);
  assert.match(h.calls[0].content[1].text, /Possibly similar compositions/);
});

await test('visual album review counts unique thumbnails across batches and the final comparison', async t => {
  const h = harness();
  t.after(h.close);
  const rows = largeShoot(121), reads = [];
  const data = await sharp({ create: { width: 40, height: 25, channels: 3, background: '#cc7755' } }).jpeg().toBuffer();
  h.replies.push(batchResult(103), batchResult(121), { summary: '选片', suggestions: [{ photo: 121, reason: '主体完整' }] });
  const result = await analyzePhotos(h.ctx, {
    request: '挑一张', signal: new AbortController().signal, rows, withImages: true,
    readPreview: async id => {
      reads.push(id);
      return { size: 'thumbnail', mime: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,' + data.toString('base64') };
    },
  });
  assert.equal(result.inspected, rows.length);
  assert.deepEqual(result.shortlist, [rows[102].assetId, rows[120].assetId]);
  assert.deepEqual([...new Set(reads)], rows.map(row => row.assetId));
  assert.deepEqual(h.calls.map(c => c.content.filter(p => p.type === 'image').length), [10, 1, 1]);
  assert.deepEqual(h.calls.at(-1).index.photosWithThumbnails, [103, 121]);
  assert.match(h.calls.at(-1).content[1].text, /103, 121/);
  assert.equal(result.items[0].assetId, rows[120].assetId);
});

await test('large task keeps the current selection and locks, and refuses out-of-shortlist choices', async t => {
  const h = harness();
  t.after(h.close);
  const rows = largeShoot(241);
  const current = { id: 'v1', number: 1, source: 'user', request: '一组', summary: '', items: [
    { assetId: rows[1].assetId, reason: '保留' }, { assetId: rows[239].assetId, reason: '候选' },
  ] };
  const task = { name: '海报', goal: '选两张', count: 2, currentId: current.id, confirmedId: current.id,
    versions: [current], lockedIds: [current.items[0].assetId] };
  const options = { request: '更换第二张', task, rows, withImages: false, signal: new AbortController().signal };
  const batches = [batchResult(50), batchResult(122), batchResult(241)];
  h.replies.push(...batches, pick(241), ...batches, pick(119), ...batches, pick(2));
  const result = await selectPhotos(h.ctx, options);
  assert.equal(result.items[0].assetId, rows[1].assetId);
  assert.equal(result.items[1].assetId, rows[240].assetId);
  const final = h.calls.at(-1).index;
  assert.deepEqual(final.photos.map(p => p.photo), [2, 50, 122, 240, 241]);
  assert.deepEqual(final.fixed, [{ position: 1, photo: 2 }]);
  assert.deepEqual(final.confirmed.photosInOrder, [2, 240]);
  await assert.rejects(selectPhotos(h.ctx, options), /越界/);
  await assert.rejects(selectPhotos(h.ctx, options), /重复/);
});

await test('invalid or cancelled screening never proceeds to the final comparison', async t => {
  const h = harness();
  t.after(h.close);
  const controller = new AbortController();
  const options = { rows: largeShoot(121), withImages: false, signal: controller.signal, request: '选一张' };
  h.replies.push(batchResult(121), batchResult(12, 12), batchResult(120));
  await assert.rejects(analyzePhotos(h.ctx, options), /分批候选/);
  await assert.rejects(analyzePhotos(h.ctx, options), /分批候选/);
  await assert.rejects(analyzePhotos(h.ctx, { ...options, onProgress: event => {
    if (event.batch === 2) controller.abort();
  } }), { name: 'AbortError' });
  assert.equal(h.calls.length, 3);
});
