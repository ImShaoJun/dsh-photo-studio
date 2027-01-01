import test from 'node:test';
import assert from 'node:assert/strict';
import { briefDates, briefScope } from '../src/shared/brief.js';

test('explicit month spans support common briefs without guessing missing years or ambiguous negatives', () => {
  for (const text of ['今年4-5月拍的照片，不要重复', '今年四五月份海边的照片', '2026年四月到五月', '今年4月至5月']) {
    assert.deepEqual(briefDates(text, 2026), { start: '2026-04', end: '2026-05' });
  }
  assert.deepEqual(briefDates('去年十一月的风景', 2026), { start: '2025-11', end: '2025-11' });
  for (const text of ['4月', '今年4月之前', '排除今年4月', '今年1月和去年2月', '2026年9月到3月', '今年13月']) {
    assert.equal(briefDates(text, 2026), null);
  }
});

test('a brief only narrows its handed-off photo set, including an empty or unknown-date range', () => {
  const rows = ['04', '05', '06', null, '05'].map((month, i) => ({
    assetId: i, pair: i === 4 ? 'related' : i === 1 ? 'jpeg-only' : 'paired',
    capturedAt: month && '2026-' + month + '-01T00:00:00', files: [],
  }));
  const dates = briefDates('今年四五月', 2026);
  assert.deepEqual(briefScope(rows, null, dates).map(r => r.assetId), [0, 1]);
  assert.deepEqual(briefScope(rows, [1, 2, 3], dates, true), []);
  assert.deepEqual(briefScope(rows, [], null), []);
  assert.deepEqual(briefScope(rows, null, null, true).map(r => r.assetId), [0, 2, 3]);
});
