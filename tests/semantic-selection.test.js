import test from 'node:test';
import assert from 'node:assert/strict';
import { createReviewRunner } from '../src/host/review-budget.js';
import { alternatives, semanticPicks } from '../src/host/semantic-selection.js';
import { selectionIntent } from '../src/shared/selection-intent.js';
import { planSelection } from '../src/host/analysis.js';
import { replacementRange } from '../src/shared/tasks.js';

const axis = (n, d = 64) => Float32Array.from({ length: d }, (_, i) => Number(n === i));
const files = Array.from({ length: 600 }, (_, i) => ({
  assetId: 'a' + i, name: i + '.jpg', hasPreview: true, camera: 'A', pair: 'jpeg-only',
  capturedAt: new Date(Date.UTC(2026, 3, 3) - Math.floor(i / 10) * 3600000 - (i % 10) * 1000).toISOString(),
}));
const photos = new Map(files.map(({ assetId }, i) => [assetId, axis(Math.floor(i / 10))]));
photos.set('a597', axis(62)); // one unusual moment, buried in a burst
const byId = new Map(files.map(r => [r.assetId, r]));
const query = '帮我选9张孩子在海边玩的照片，穿插环境，有故事感';
const localSearch = { enabled: true, plan: true, wait: true };
function setup(overrides = {}) {
  const sent = [], calls = [], progress = [];
  const run = createReviewRunner({
    marksFor: async () => ({}), visualIndex: { run: (_a, _plan, args, decide) => decide(args) },
    planSelection: async args => {
      calls.push(args);
      return { queries: [{ text: '孩子跳起来', weight: 1 }, { text: '大海', weight: 0.5 }] };
    },
    semantic: { snapshot: async (_scan, rows, signal, wait) => ({
      signal, photos: new Map(rows.map(row => [row.assetId, photos.get(row.assetId)])),
      encode: async text => axis(/孩子/.test(text) ? 62 : 20),
    }) },
    readFeatures: async (_, rows) => rows.map(row => ({ score: row.assetId === 'a597' ? -5 : 2, values: [0] })),
    focusPhotos: async args => { sent.push(args); return { priorities: [1], inspected: args.rows.length }; },
    ...overrides,
  });
  const choose = (options = {}, decide) => run({}, null, { request: query, withImages: true, localSearch, rows: files,
    signal: new AbortController().signal, onProgress: p => progress.push(p.stage), ...options }, async args => {
    sent.push(args);
    return decide ? decide(args) : { items: [], inspected: args.rows.length };
  });
  return { choose, sent, calls, progress };
}

test('strip distribution and control words; separate subject, burst and scene changes', () => {
  assert.deepEqual(selectionIntent('帮我选9张孩子在海边玩的照片，准备发朋友圈').queries.map(q => q.text), ['孩子在海边玩']);
  assert.equal(selectionIntent('只换第 2 张，保留其他照片。', '', true).queries.length, 0);
  assert.equal(selectionIntent('第二张表情更自然', '', true).strategy, 'burst');
  assert.equal(selectionIntent('只换第二张，换个场景', '', true).strategy, 'different');
  assert.equal(selectionIntent('把第二张换成一张远景', '', true).strategy, 'subject');
  assert.equal(selectionIntent('今年4月至5月选6张美食照片').queries[0].text, '美食');
  assert.equal(selectionIntent('为什么没选海边的照片？').question, true);
  assert.equal(selectionIntent('发朋友圈，避免重复').queries.length, 0);
});

test('DSH planner sees the brief and goal only, no candidate, filename, preference or image', async () => {
  let content;
  const ctx = { get: key => key === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'local', model: 'test' }) } :
    { prepareCall: async () => ({ async *stream({ messages }) {
      content = messages[0].content;
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '{"queries":[{"text":"海滩","weight":1}]}' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    } }) } };
  const plan = await planSelection(ctx, { request: query, goal: '海边', photos: files, signal: new AbortController().signal });
  assert.equal(plan.queries[0].text, '海滩');
  assert.deepEqual(content, [{ type: 'text', text: JSON.stringify({ request: query, goal: '海边' }) }]);
});

test('a semantic frame can win within a burst before grouping, while coverage and caller scope survive', async () => {
  const { choose, sent, calls, progress } = setup();
  const result = await choose();
  assert.ok(result.shortlist.includes('a597'));
  assert.ok(result.shortlist.some(id => Number(id.slice(1)) >= 200 && Number(id.slice(1)) < 210));
  assert.equal(new Set(result.shortlist).size, 36);
  assert.equal(result.review.semantic.indexed, 600);
  assert.deepEqual(result.review.semantic.candidates, result.shortlist);
  assert.equal(result.review.semantic.planner, 'model');
  assert.equal(calls.length, 1);
  assert.ok(progress.includes('semantic'));
  assert.equal(sent[0].rows.length, 36);
  assert.equal(sent[0].sourceCount, 600);
  assert.ok(sent[0].rows.every(r => !r.embedding));
  assert.equal(sent[0].photos, undefined);
  const other = await choose({ request: '选6张大海的照片' });
  assert.equal(other.review.semantic.planner, 'local');
  assert.equal(calls.length, 1);
  assert.notDeepEqual(other.shortlist, result.shortlist);
});

test('one-slot retrieval expands the task only locally, finds the missing burst and validates the final scope', async () => {
  const task = { assetIds: files.map(r => r.assetId), currentId: 'v', count: 6, lockedIds: ['a0'], versions: [
    { id: 'v', items: [0, 590, 20, 30, 40, 50].map(i => files[i]), shortlist: Array.from({ length: 36 }, (_, i) => 'a' + (i * 10)) },
  ] };
  const fallbackIds = replacementRange(task, 1, byId);
  assert.ok(!fallbackIds.includes('a597'));
  const options = { task, slot: 1, fallbackIds, request: '只换第二张，表情更自然' };
  const { choose, sent } = setup();
  const result = await choose(options);
  assert.equal(result.review.total, 30);
  assert.equal(result.review.semantic.strategy, 'burst');
  assert.equal(sent[0].rows.length, 30);
  assert.ok(sent[0].rows.some(r => r.assetId === 'a597'));
  for (const fixed of task.versions[0].items) assert.ok(sent[0].rows.some(r => r.assetId === fixed.assetId));
  assert.equal(sent[0].rows.filter(r => Number(r.assetId.slice(1)) >= 590).length, 10);
  await assert.rejects(choose(options, args => ({ items: [files.find(f => !args.rows.some(r => r.assetId === f.assetId))] })), /候选之外/);
  const fallback = setup({ semantic: { snapshot: async () => null } });
  await fallback.choose(options);
  assert.deepEqual(new Set(fallback.sent[0].rows.map(r => r.assetId)), new Set(fallbackIds));
});

test('manual alternatives rank by the anchor or by difference to the set; never include current picks', () => {
  const excluded = new Set(['a0', 'a20']);
  const get = strategy => alternatives(files, 'a0', excluded, { photos, strategy }, 6).map(r => r.assetId);
  assert.ok(get('similar').every(id => Number(id.slice(1)) < 10 && id !== 'a0'));
  assert.ok(get('different').every(id => ![0, 2].includes(Math.floor(Number(id.slice(1)) / 10))));
  assert.equal(new Set(get('different').map(id => Math.floor(Number(id.slice(1)) / 10))).size, 6);
  assert.deepEqual(get('burst'), get('similar'));
});

test('partial coverage reserves slots for unindexed rows and respects strong marks', async () => {
  const rows = files.map((r, i) => ({ ...r, mark: i === 597 ? 'reject' : i === 589 ? 'keep' : undefined }));
  const { choose } = setup({ semantic: { snapshot: async (_, __, signal) => ({
    signal, photos: new Map([...photos].slice(0, 100)), partial: true, encode: async () => axis(3),
  }) } });
  const result = await choose({ rows });
  assert.ok(result.shortlist.includes('a589'));
  assert.ok(!result.shortlist.includes('a597'));
  assert.equal(result.review.semantic.partial, true);
  assert.ok(result.shortlist.filter(id => Number(id.slice(1)) >= 100).length > 15);
});

test('no semantic or planning calls for text only, ask-only, small or full requests, or disabled analysis', async () => {
  let accesses = 0;
  const { choose, calls, sent } = setup({ semantic: { snapshot: async () => { accesses++; } } });
  await choose({ withImages: false });
  await choose({ discussing: true, rows: files.slice(0, 6) });
  await choose({ rows: files.slice(0, 20) });
  await choose({ reviewMode: 'full' });
  await choose({ localSearch: undefined });
  assert.equal(accesses, 0);
  assert.equal(calls.length, 0);
  assert.equal(sent[3].rows.length, 600);
});

test('malformed or failing planning falls back without another call, cancellation never proceeds', async () => {
  for (const planSelection of [async () => ({ queries: [{ text: '猫', weight: 35, assetId: 'a0' }] }),
    async () => { throw new Error('billing error'); }]) {
    const { choose, sent } = setup({ planSelection });
    const r = await choose();
    assert.equal(r.review.semantic.planner, 'fallback');
    assert.ok(r.review.semantic.phrases.includes('孩子在海边玩'));
    assert.equal(sent.length, 1);
  }
  const ctl = new AbortController();
  const { choose, sent } = setup({ planSelection: async () => { ctl.abort(); } });
  await assert.rejects(choose({ signal: ctl.signal }), { name: 'AbortError' });
  assert.equal(sent.length, 0);
});

test('diversity excludes near-identical shots across different groups while options remain', () => {
  const rows = files.slice(0, 50);
  const map = new Map(rows.map((r, i) => [r.assetId, axis(i === 1 ? 0 : i)]));
  const result = semanticPicks(rows, rows.map(r => [r]), new Set(), { score: new Map(), order: () => 0 },
    { photos: map, channels: [{ weight: 1, values: new Map(rows.map((r, i) => [r.assetId, 50 - i])) }], summary: {} }, 9);
  assert.ok(result.includes(rows[0]));
  assert.ok(!result.includes(rows[1]));
  assert.equal(result.length, 36);
});

test('semantic fine review only expands nominated frames and stays at 36 + 24', async () => {
  const { choose, sent } = setup();
  const { review } = await choose({ reviewMode: 'fine' });
  assert.equal(review.semantic.candidates.length, 36);
  assert.equal(review.semantic.detail.length, 24);
  assert.deepEqual(sent.map(call => call.rows.length), [36, 24]);
  assert.equal(sent[1].detailed, true);
});
