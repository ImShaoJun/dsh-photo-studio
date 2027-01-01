import test from 'node:test';
import assert from 'node:assert/strict';
import { createPreviewQueue } from '../src/shared/preview-queue.js';

await test('automatic thumbnail queue caps concurrency, deduplicates and prioritizes large views', async () => {
  const queue = createPreviewQueue(2), releases = [], order = []; let active = 0, maximum = 0;
  const task = name => () => new Promise(resolve => { order.push(name); maximum = Math.max(maximum, ++active); releases.push(() => { active--; resolve(name); }); });
  const first = queue.run('a', task('a')), second = queue.run('b', task('b'));
  assert.equal(queue.run('a', task('duplicate')), first);
  const third = queue.run('c', task('c')), large = queue.run('large', task('large'), true);
  await Promise.resolve(); assert.deepEqual(order, ['a', 'b']);
  releases.shift()(); await new Promise(setImmediate); assert.deepEqual(order, ['a', 'b', 'large']);
  releases.shift()(); await new Promise(setImmediate); assert.deepEqual(order, ['a', 'b', 'large', 'c']);
  while (releases.length) releases.shift()();
  await Promise.all([first, second, third, large]); assert.equal(maximum, 2);
  queue.close(); await assert.rejects(queue.run('closed', task('closed')), /closed/);
});

await test('closing thumbnail queue cancels queued work without executing it', async () => {
  const queue = createPreviewQueue(1); let finish, called = false;
  const running = queue.run('active', () => new Promise(resolve => { finish = resolve; }));
  const pending = queue.run('pending', () => { called = true; });
  const rejected = assert.rejects(pending, /closed/);
  await Promise.resolve(); queue.close(); await rejected;
  finish(); await running; assert.equal(called, false);
});
