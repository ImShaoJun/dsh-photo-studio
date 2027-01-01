import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { taskIntent } from '../src/shared/tasks.js';
import { photoSettings, adjustPixels } from '../src/shared/adjustments.js';
import { renderPhoto } from '../src/host/retouch.js';

test('numbered retouching targets the displayed position even when locked, without hijacking swaps', () => {
  const items = Array.from({ length: 4 }, (_, i) => ({ assetId: 'p' + (8 - i) }));
  const task = { currentId: 'v3', versions: [{ id: 'v3', items }], lockedIds: ['p6'] };
  for (const request of ['第三张该如何修', '把第三张调成黑白', '已锁定的第三张怎么修？', '第 3 张如何修？', '第三张怎么调色', '把第三张调亮一点', '图3的高光怎么处理', '怎么修第三张？',
    '帮我处理第三张', '第三张构图怎么样？', '第三张怎么调整？', 'How should I edit photo 3?']) {
    assert.deepEqual(taskIntent(task, request), { photo: 2 }, request);
  }
  assert.deepEqual(taskIntent(task, '第三张和第四张怎么修'), { discuss: true });
  assert.deepEqual(taskIntent(task, '怎么修这张？'), { choosePhoto: true });
  assert.deepEqual(taskIntent(task, '第5张怎么修'), { missing: true });
  assert.deepEqual(taskIntent(task, '挑三张做精修'), { count: 3 });
  assert.deepEqual(taskIntent(task, '只换第三张'), { slot: 2 });
  assert.deepEqual(taskIntent(task, '把第三张换成暖色的那张'), { slot: 2 });
  assert.deepEqual(taskIntent(task, '为什么选第一张？'), { discuss: true });
});

test('tone controls clamp untrusted values, preserve alpha and isolate highlights, shadows and color', () => {
  const src = Uint8ClampedArray.from([32,32,32,99, 130,130,130,255, 220,220,220,255]);
  const render = p => { const a = src.slice(); adjustPixels(a, 4, p); return a; };
  assert.deepEqual(render({}), src);
  assert.deepEqual(photoSettings({ exposure: 100, contrast: -999, saturation: NaN, script: 'evil' }),
    { exposure: 2, highlights: 0, shadows: 0, contrast: -100, warmth: 0, saturation: 0 });
  const highlights = render({ highlights: -60 });
  const shadows = render({ shadows: 60 });
  assert.ok(220 - highlights[8] > 32 - highlights[0]);
  assert.ok(shadows[0] - 32 > shadows[8] - 220);
  assert.equal(highlights[3], 99);
  const warm = render({ warmth: 60 });
  assert.ok(warm[4] > warm[6]);
  const rgb = Buffer.from([180, 30, 50]);
  adjustPixels(rgb, 3, { saturation: -100 });
  assert.equal(rgb[0], rgb[1]);
  assert.equal(rgb[1], rgb[2]);
});

test('preview and derivative respect orientation, strip metadata, limit resolution and honor cancellation', async () => {
  const jpeg = await sharp({ create: { width: 4500, height: 30, channels: 3, background: '#555555' } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const render = adjustments => renderPhoto(jpeg, adjustments, new AbortController().signal);
  const preview = await render(null);
  assert.equal(preview.height, 1440);
  const copy = await render({ exposure: 1 });
  assert.equal(copy.height, 4096);
  const image = sharp(Buffer.from(copy.dataUrl.split(',')[1], 'base64'));
  assert.equal((await image.metadata()).exif, undefined);
  assert.ok((await image.stats()).channels[0].mean > 100);
  await assert.rejects(renderPhoto(jpeg, {}, AbortSignal.abort()), { name: 'AbortError' });
});
