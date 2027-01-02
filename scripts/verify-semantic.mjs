// End-to-end smoke test in an isolated profile. No DSH model, no personal files.
// Supply a local directory with the three pinned files, or explicitly --download.
import assert from 'node:assert/strict';
import { mkdir, mkdtempDisposable, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createPhotoBackend } from '../src/host/backend.js';
import { openLibrary } from '../src/host/local-library.js';
import { samplePreview } from '../src/host/analysis.js';
import { sample } from '../src/shared/sample.js';

const source = process.argv[2];
assert.ok(source, 'Pass the model directory or --download');
const base = resolve('.photograph-host-tests');
await mkdir(base, { recursive: true });
const tmp = await mkdtempDisposable(join(await realpath(base), 'clip-'));
const tables = { library: {}, marks: {}, reviews: {}, tasks: {} };
const store = { async loadAll() { return { tables }; }, async putRecord(table, key, value) { tables[table][key] = value; } };
let host;
const owner = args => host.dispatch(args, { caller: 'user' });
const action = (op, args) => owner({ method: 'semanticAction', op, ...args });
async function until(done) {
  const end = Date.now() + 20 * 60_000;
  while (Date.now() < end) {
    const status = await owner({ method: 'semanticStatus' });
    if (status.issue) throw new Error('Local test failed during ' + status.issue);
    if (done(status)) return status;
    await wait(100);
  }
  throw new Error('Index did not finish in time.');
}
try {
  const folder = join(tmp.path, '海岸 样片');
  await mkdir(folder);
  for (const row of sample.index) await writeFile(join(folder, row.name), await samplePreview(row));
  const screens = [];
  const open = async () => {
    host = createPhotoBackend({ store, library: await openLibrary(store, tmp.path), art: null,
      planSelection: async () => ({ queries: [{ text: '灯塔', weight: 1 }, { text: '海浪', weight: 0.6 }] }),
      analyzePhotos: async ({ rows }) => {
        screens.push(rows.length);
        return { inspected: 0, model: 'offline-stub', summary: 'Smoke test',
          items: rows.slice(0, 2).map(row => ({ assetId: row.assetId, reason: 'Smoke test' })) };
      } });
    return owner({ method: 'scan', path: folder, confirmed: true, view: 'workbench' });
  };
  const { index, scanId } = await open();
  if (source === '--download') await action('download');
  else await action('import', { source: await realpath(source) });
  await until(s => s.installed && s.phase === 'done');
  const assetIds = index.map(row => row.assetId);
  const query = (scanId, query, ids = assetIds) => owner({ method: 'semanticSearch', scanId, query, assetIds: ids });
  for (const [term, pos] of [['海边的灯塔', 2], ['海浪拍打礁石', 1], ['帆船', 5]]) {
    const { ids, compared } = await query(scanId, term);
    assert.equal(compared, 6);
    const rank = ids.indexOf(index.find(r => r.name === sample.index[pos].name).assetId) + 1;
    console.log(term, 'rank', rank);
    assert.ok(rank > 0 && rank <= 2);
  }
  assert.deepEqual((await query(scanId, '灯塔', [assetIds[0]])).ids, [assetIds[0]]);
  await action('disable');
  await assert.rejects(query(scanId, '海边'));
  await host.close();
  const second = await open();
  assert.equal((await owner({ method: 'semanticStatus' })).enabled, false);
  await action('enable');
  assert.equal((await until(s => s.phase === 'done')).cached, 6);
  assert.equal((await query(second.scanId, '灯塔')).ids.length, 6);
  const referenceId = assetIds[0];
  const neighbors = await owner({ method: 'semanticSearch', scanId: second.scanId, assetIds, referenceId });
  assert.ok(!neighbors.ids.includes(referenceId));
  assert.equal(neighbors.ids.length, 5);
  for (let i = 0; i < 6; i++) for (const row of sample.index) {
    await writeFile(join(folder, i + '-' + row.name), await samplePreview(row));
  }
  const larger = await owner({ method: 'scan', path: folder, confirmed: true, view: 'workbench' });
  const report = await owner({ method: 'analyze', scanId: larger.scanId, request: '挑两张灯塔和海浪，有故事感',
    asTask: true, withImages: true, localSearch: { enabled: true, wait: true, plan: true } });
  assert.equal(report.task.assetIds.length, 42);
  assert.equal(report.coverage.semantic.indexed, 42);
  assert.equal(report.coverage.semantic.planner, 'model');
  assert.ok(screens.length === 1 && screens[0] <= 36 && screens[0] >= 2);
  console.log('PASS: image query and semantic shortlist with a deterministic DSH stub', screens);
  assert.equal((await action('clear')).cached, 0);
  assert.equal((await action('remove')).installed, false);
  console.log('PASS: Chinese-CLIP CPU worker, offline search, persistence, disable, clear and remove', process.platform, process.arch);
} finally {
  await host?.close();
  await tmp.remove();
}
