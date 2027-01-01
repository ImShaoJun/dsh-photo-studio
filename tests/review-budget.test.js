import test from 'node:test';
import assert from 'node:assert/strict';
import { createReviewRunner, localGroups } from '../src/host/review-budget.js';
import { reviewLimits } from '../src/shared/tasks.js';

function photos(total, burst = 1) {
  return Array.from({ length: total }, (_, i) => ({
    assetId: 'asset-' + i, name: 'file-' + i + '.jpg', hasPreview: true, camera: 'A', pair: 'jpeg-only',
    capturedAt: new Date(Date.UTC(2026, 0, 1) - Math.floor(i / burst) * 3600000 - (i % burst) * 1000).toISOString(),
  }));
}

function fixture(hooks = {}) {
  const local = [], calls = [], stages = [];
  const run = createReviewRunner({
    visualIndex: { run: (_album, _plan, options, decide) => decide(options) },
    readFeatures: async (_album, rows) => {
      assert.ok(rows.length <= 24);
      local.push(...rows);
      return rows.map(() => ({ score: 1, values: [1] }));
    },
    marksFor: async () => ({}),
    focusPhotos: async options => {
      calls.push(options);
      return { priorities: [2], inspected: options.rows.length };
    },
    ...hooks,
  });
  return { local, calls, stages, async choose(rows, options = {}) {
    return run({}, null, { rows, request: '选六张', withImages: true, signal: new AbortController().signal,
      onProgress: note => stages.push(note.stage), ...options }, async args => {
      calls.push(args);
      return { items: [], inspected: args.withImages ? args.rows.length : 0 };
    });
  } };
}

test('1,403 photos stay local until the budgeted final shortlist, sample covers both ends and respects picks', async () => {
  const rows = photos(1403);
  rows[222].mark = 'keep';
  rows[0].mark = 'reject';
  const f = fixture();
  const result = await f.choose(rows);
  assert.equal(f.local.length, 1403);
  assert.deepEqual(f.calls.map(call => call.rows.length), [36]);
  assert.equal(result.review.considered, 36);
  assert.equal(result.review.total, 1403);
  assert.ok(!result.shortlist.includes(rows[0].assetId));
  assert.ok(result.shortlist.includes(rows[222].assetId));
  assert.ok(result.shortlist.some(id => Number(id.slice(6)) > 1350));
  assert.equal(f.calls[0].sampled, true);
  assert.equal(f.calls[0].sourceCount, 1403);
  assert.equal(result.inspected, 36);
});

test('local scores break burst ties, and a human pick wins ahead of sharpness', () => {
  const rows = photos(4, 2);
  const features = new Map(rows.map((r, i) => [r.assetId, { values: [1], score: i }]));
  rows[2].mark = 'keep';
  const { groups } = localGroups(rows, features, null, true);
  assert.deepEqual(groups.map(group => group[0].assetId), ['asset-1', 'asset-2']);
});

test('fine mode expands only nominated bursts and preserves the current set including locks', async () => {
  const rows = photos(1403, 10);
  const task = { count: 2, currentId: 'v', lockedIds: ['asset-1399'], versions: [
    { id: 'v', items: [{ assetId: 'asset-1399' }, { assetId: 'asset-998' }] },
  ] };
  const f = fixture();
  const result = await f.choose(rows, { reviewMode: 'fine', task });
  assert.deepEqual(f.calls.map(call => call.rows.length), [36, 24]);
  const [first, final] = f.calls;
  const added = final.rows.filter(r => !first.rows.some(it => it.assetId === r.assetId));
  const group = row => Math.floor(Number(row.assetId.slice(6)) / 10);
  assert.equal(added.length, 9);
  assert.ok(added.every(r => group(r) === group(first.rows[1])));
  for (const call of f.calls) {
    for (const id of ['asset-1399', 'asset-998']) assert.ok(call.rows.some(r => r.assetId === id));
  }
  assert.equal(result.review.expanded, 9);
  assert.equal(result.review.considered, 45);
  assert.equal(result.inspected, 60);
  assert.equal(final.detailed, true);
});

test('small fine selections need only one pass; complete scope and metadata-only never trigger local image reads', async () => {
  const f = fixture();
  await f.choose(photos(24), { reviewMode: 'fine' });
  await f.choose(photos(128), { reviewMode: 'full' });
  await f.choose(photos(290), { withImages: false });
  assert.deepEqual(f.calls.map(c => c.rows.length), [24, 128, 36]);
  assert.equal(f.local.length, 0);
  assert.equal(f.calls[0].detailed, true);
  assert.deepEqual(reviewLimits('fine', 24), { first: 0, detail: 24 });
  assert.deepEqual(reviewLimits('fine', 25), { first: 25, detail: 24 });
  assert.deepEqual(reviewLimits('fine', 2000), { first: 36, detail: 24 });
  assert.deepEqual(reviewLimits('quick', 2000), { first: 36, detail: 0 });
});

test('cancellation stops before uploading thumbnails, and a model switch blocks the detailed pass', async () => {
  const ctl = new AbortController();
  const f = fixture({ readFeatures: async (_album, rows) => { ctl.abort(); return rows.map(() => ({ values: [0], score: 0 })); } });
  await assert.rejects(f.choose(photos(100), { signal: ctl.signal }), { name: 'AbortError' });
  assert.equal(f.calls.length, 0);
  let model = 'original';
  const g = fixture({ modelKey: () => model, focusPhotos: async () => { model = 'other'; return { priorities: [1] }; } });
  await assert.rejects(g.choose(photos(50), { reviewMode: 'fine' }), /模型已切换/);
  assert.equal(g.calls.length, 0);
});
