import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, inject } from '../index.js';

await test('Host registers authenticated RPC, separate storage and the scoped Agent Tool', async () => {
  const cleanups = [], opened = []; let route, tool; const owner = { principal: { kind: 'owner' }, signal: new AbortController().signal };
  const ctx = {
    connection: {
      browserPeer: { principal: { kind: 'owner' }, signal: new AbortController().signal },
      admit() { assert.fail('The host already authenticated this request'); },
      rpc: { handle(path, handle) { route = { path, handle }; } },
    },
    storage: { backend: { get(name) { assert.equal(name, 'json'); return { kv: { async open(descriptor) { opened.push(descriptor); return { async loadAll() { return { tables: { marks: {}, reviews: {} } }; }, async putRecord() {}, async close() {} }; } } }; } } },
    tools: { register(definition) { tool = definition; return () => {}; } },
    inject(deps, start) { assert.deepEqual(deps, ['webServer']); start(this); },
    effect(factory) { cleanups.push(factory()); },
  };
  const { mkdtemp, mkdir } = await import('node:fs/promises');
  const oldLocal = process.env.LOCALAPPDATA;
  await mkdir('.photograph-host-tests', { recursive: true });
  process.env.LOCALAPPDATA = await mkdtemp('.photograph-host-tests/profile-');
  try { await apply(ctx); } finally {
    if (oldLocal === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocal;
  }
  assert.deepEqual(inject, ['connection', 'storage', 'storage.backend.json', 'tools']);
  assert.deepEqual(opened.map(unit => [unit.name, unit.version, unit.tables]), [
    ['photograph_marks', 1, ['marks']], ['photograph_reviews', 1, ['reviews']],
    ['photograph_tasks', 1, ['tasks']], ['photograph_library', 1, ['library']],
  ]);
  assert.equal(route.path, '/photograph');
  assert.notEqual(ctx.connection.browserPeer, owner);
  assert.equal(tool.parameters.additionalProperties, false);
  assert.ok(!tool.parameters.properties.method.enum.includes('setMarks'));
  assert.ok(!tool.parameters.properties.method.enum.includes('resolveReview'));
  assert.equal(opened[2].layout, 'per-record');
  const attachment = { attachmentId: 'test', mediaType: 'image/jpeg' };
  assert.deepEqual(tool.output.render({ method: 'preview' }, { attachment }), [{ type: 'image', attachment }]);
  const signal = new AbortController().signal;
  const rpc = payload => route.handle('photograph.dispatch', payload, signal, owner);
  const toolStatus = await tool.execute({ method: 'status' }, { signal });
  const list = { method: 'listTasks', scanId: 'sample' };
  assert.equal((await rpc(list)).value.tasks.length, 3);
  await assert.rejects(tool.execute(list, { signal }), { code: 'FORBIDDEN' });
  assert.deepEqual(await rpc({ method: 'status' }), { ok: true, value: toolStatus });
  assert.equal((await route.handle('unexpected', list, signal, owner)).error.code, 'UNKNOWN_ENDPOINT');
  const { resolve, parse } = await import('node:path');
  await assert.rejects(tool.execute({ method: 'scan', path: resolve('example'), confirmed: true }, { signal }), { code: 'USER_CONSENT_REQUIRED' });
  assert.equal((await rpc({ method: 'scan', path: parse(resolve('.')).root, confirmed: true })).error.code, 'OUTSIDE_SCOPE');
  const folder = await mkdtemp('.photograph-host-tests/模拟中文目录-');
  const { writeFile } = await import('node:fs/promises');
  await writeFile(resolve(folder, '测试.CR3'), 'fixture');
  const scan = await rpc({ method: 'scan', path: resolve(folder), requirePhotos: true, confirmed: true });
  assert.equal(scan.ok, true);
  assert.equal(scan.value.index[0].name, '测试.CR3');
  for (const dispose of cleanups.reverse()) await dispose?.();
});
