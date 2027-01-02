import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

async function createClient({ home = false, modelStatus = { mode: 'vision' }, outdated = false, raw = false, rawSet = false, visible, supportedCount, semanticSearch, center, tasks = [] } = {}) {
  const source = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8');
  const states = [], previews = [], delayedOriginals = [], analyses = [];
  let cursor = 0, renderReal, translations, desk = 'light'; let effects = [];
  const hold = { original: false, raw: false };
  const decodes = [];
  const originalIds = () => previews.filter(request => request.size === 'full').map(request => request.assetId);
  const state = initial => { const i = cursor++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value; }]; };
  let deps = [], previous = [], cleanup = [];
  function runChangedEffects() {
    effects.forEach((fn, i) => {
      const next = deps[i], last = previous[i];
      if (next && last && next.length === last.length && next.every((value, j) => Object.is(value, last[j]))) return;
      cleanup[i]?.();
      cleanup[i] = fn();
    });
    previous = deps;
  }
  const React = {
    createElement(type, props, ...children) {
      if (typeof type === 'function') return type(props || {});
      return { type, props: props || {}, children: children.flat(Infinity).filter(x => x !== false && x != null) };
    },
    useState: state, useRef: value => state(() => ({ current: value }))[0],
    useEffect(fn, keys) { effects.push(fn); deps.push(keys); },
    useMemo: compute => compute(), useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
  };
  const ctx = {
    locale: { register(id, locales) { translations = locales.zh; return () => {}; }, bind: () => key => translations[key] || key },
    get: () => ({ rpc: { call: async (_path, _method, args, signal) => {
      if (args.method === 'modelStatus') return { ok: true, value: modelStatus };
      if (args.method === 'semanticSearch') return { ok: true, value: await semanticSearch(args, signal) };
      if (args.method === 'getReviews') return { ok: true, value: { reviews: [] } };
      if (args.method === 'analyze') {
        analyses.push(args);
        return { ok: true, value: { summary: 'test', model: 'offline', count: 1, inspected: 0 } };
      }
      if (args.method === 'listTasks') return outdated
        ? { ok: false, error: { code: 'UNKNOWN_METHOD', message: 'Unknown Photograph operation.' } }
        : { ok: true, value: { tasks } };
      if (args.method === 'decodeRaw') {
        const request = { signal, assetId: args.assetId };
        decodes.push(request);
        if (hold.raw) await new Promise(resolve => { request.resolve = resolve; });
        return { ok: true, value: { mime: 'image/jpeg', size: 'decoded', width: 3000, height: 4000, source: 'raw', dataUrl: 'data:image/jpeg;base64,/9j/decoded' } };
      }
      previews.push(args);
      if (args.method === 'savedThumbnail') return { ok: true, value: {
        dataUrl: 'data:image/jpeg;base64,/9j/' + args.assetId + (args.detail ? '/edited-detail' : '/edited-thumb') } };
      if (args.assetId === 'panorama' && args.size === 'thumbnail') return { ok: false, error: { code: 'PHOTO_ERROR' } };
      if (args.size === 'full' && hold.original) await new Promise(resolve => delayedOriginals.push({ resolve, signal, assetId: args.assetId }));
      return { ok: true, value: { mime: 'image/jpeg', size: args.size, dataUrl: 'data:image/jpeg;base64,/9j/' + args.assetId + '/' + args.size } };
    } } }),
    effect: factory => factory(),
    slots: { inject: (name, factory) => factory(), register() {} },
    set renderReal(value) { renderReal = value; },
  };
  let observer;
  class IntersectionObserver {
    constructor(callback) { observer = this; this.callback = callback; this.nodes = []; }
    observe(target) { this.nodes.push(target); this.callback([{ target, isIntersecting: true }]); }
    disconnect() { this.nodes = []; }
    moveTo(ids) { this.callback(this.nodes.map(target => ({ target, isIntersecting: ids.includes(target.dataset.thumbnail) }))); }
  }
  const sandbox = { window: { innerWidth: 1200, __ModuleLoader__: { load: definition => definition.factory(() => React).apply(ctx) } }, document: { activeElement: null }, IntersectionObserver, AbortController, AbortSignal };
  // Give the viewer tracked object URLs while retaining the fake image labels in the assertions.
  const live = new Set(), timers = new Map();
  sandbox.setTimeout = (fn, delay) => { timers.set(fn, delay); return fn; };
  sandbox.clearTimeout = fn => timers.delete(fn);
  const settle = async () => {
    const scheduled = [...timers.keys()];
    timers.clear();
    scheduled.forEach(fn => fn());
    await new Promise(setImmediate);
  };
  let serial = 0;
  sandbox.Uint8Array = { fromBase64: label => label };
  sandbox.Blob = class { constructor([label]) { this.label = label; } };
  sandbox.URL = {
    createObjectURL(blob) { const url = 'blob:' + ++serial + '/' + blob.label; live.add(url); return url; },
    revokeObjectURL(url) { assert.ok(live.delete(url), 'revoke an owned URL exactly once'); },
  };
  vm.runInNewContext(source.replace('function RealWorkbench(', 'ctx.thumbnailRecords = thumbnailRecords; ctx.renderReal = RealWorkbench; function RealWorkbench('), sandbox);
  const names = ['landscape', 'portrait', 'panorama'];
  const data = { lastTab: home ? null : 'library', scanId: 'synthetic', path: 'synthetic', index: names.map((id, i) => ({
    assetId: id, name: id + '.JPG', capturedAt: `2026-12-0${3 - i}T08:00:00`, metadata: {},
    pair: 'jpeg-only', files: [{ id, name: id + '.JPG' }], hasPreview: true,
  })), marks: {}, reviews: [], catalog: { files: [], relations: [] } };
  if (supportedCount) {
    data.supportedCount = supportedCount;
    data.catalog.files = data.index.flatMap(item => item.files);
    data.truncated = supportedCount > data.catalog.files.length;
  }
  for (const item of rawSet ? data.index : raw ? [data.index[0]] : []) Object.assign(item, {
    name: item.assetId + '.RW2', pair: 'raw-only', files: [{ id: item.assetId, name: item.assetId + '.RW2', kind: 'raw' }],
    previewSource: 'rw2-embedded', canDecodeRaw: true,
  });
  const viewport = { ids: visible ?? names, moveTo: ids => observer.moveTo(ids) };
  const render = () => {
    cursor = 0; effects = []; deps = [];
    const tree = renderReal({ data, desk, setDesk: value => { desk = value; }, onSaved() {}, onModalChange() {}, semantic: semanticSearch && { ready: true } });
    tree.props.ref.current = { querySelector: selector => selector === '.phg-center' ? center ?? null : null,
      querySelectorAll: () => viewport.ids.map(id => ({ dataset: { thumbnail: id } })), focus() {} };
    return tree;
  };
  const walk = (node, predicate) => !node || typeof node !== 'object' ? [] : [...(predicate(node) ? [node] : []), ...node.children.flatMap(child => walk(child, predicate))];
  const classes = (tree, name) => walk(tree, node => (node.props.className || '').split(' ').includes(name));
  const button = (tree, label) => walk(tree, node => node.type === 'button' &&
    (node.children.includes(label) || node.props['aria-label'] === label))[0];
  const view = () => classes(render(), 'phg-modal')[0];
  const photos = tree => walk(tree, node => node.type === 'img');
  const mainImages = tree => classes(tree, 'pv-canvas').flatMap(photos);
  function checkMain(...ids) {
    const modal = view();
    assert.ok(modal);
    for (const label of ['查看原图', '查看内嵌大图', '内嵌大图']) {
      assert.equal(button(modal, label), undefined, 'no secondary full-size toggle: ' + label);
    }
    const images = mainImages(modal);
    assert.equal(images.length, ids.length);
    images.forEach((image, i) => {
      assert.ok(image.props.src.endsWith('/' + ids[i] + '/full'), 'main canvas must show the current full JPEG');
      assert.ok(live.has(image.props.src), 'each visible JPEG must have its own active object URL');
      assert.equal(image.props.style.width, '100%');
    });
    assert.equal(live.size, ids.length, 'no hidden or obsolete large images');
  }
  render();
  runChangedEffects();
  await new Promise(setImmediate);
  return { render, hold, decodes, previews, analyses, originalIds, delayedOriginals, classes, walk, button, live, settle,
    view, photos, mainImages, checkMain, viewport, runChangedEffects, thumbnailRecords: ctx.thumbnailRecords, delays: () => [...timers.values()],
    runEffects: () => effects.forEach(effect => effect()) };
}

await test('clipboard uses full photo pixels, limits large canvases and crops just one sample', async () => {
  const source = await fs.readFile(new URL('../src/client/photo-actions.js', import.meta.url), 'utf8');
  const draws = [];
  const canvas = { getContext: () => ({ drawImage: (_image, ...args) => draws.push(args) }),
    toBlob: (done, type) => done({ type }) };
  const png = vm.runInNewContext(source + '\nclipboardPng', { document: { createElement: () => canvas } });
  const input = { complete: true, naturalWidth: 6000, naturalHeight: 4000 };
  const signal = new AbortController().signal;
  assert.equal((await png(input, undefined, signal)).type, 'image/png');
  assert.deepEqual(draws[0], [0, 0, 6000, 4000, 0, 0, 4096, 2731]);
  assert.equal(canvas.width * canvas.height, 0);
  await png({ complete: true, naturalWidth: 1152, naturalHeight: 768 }, 4, signal);
  assert.deepEqual(draws[1], [384, 384, 384, 384, 0, 0, 384, 384]);
  await assert.rejects(png(input, undefined, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(draws.length, 2);
});

await test('2,000 thumbnails notify only their subscribers, detach offscreen and keep a bounded cache', async () => {
  const { thumbnailRecords } = await createClient();
  const index = Array.from({ length: 2000 }, (_, assetId) => ({ assetId, hasPreview: true }));
  const records = thumbnailRecords(index);
  const first = records.get(0), last = records.get(1999);
  let firstUpdates = 0, lastUpdates = 0;
  first.subscribe(() => firstUpdates++);
  last.subscribe(() => lastUpdates++);
  first.retain();
  first.store('first');
  assert.equal(firstUpdates, 1);
  assert.equal(lastUpdates, 0);
  const closeStrip = first.subscribeStrip(() => {});
  first.release();
  assert.equal(first.image, 'first', 'the filmstrip still uses the shared image');
  closeStrip();
  assert.equal(first.image, undefined);
  for (let id = 1; id < index.length; id++) {
    const record = records.get(id);
    record.retain();
    record.store('image-' + id);
    record.release();
    assert.equal(record.image, undefined);
  }
  first.retain();
  assert.equal(first.needed, true, 'a long scroll evicts early thumbnails');
  last.retain();
  assert.equal(last.image, 'image-1999');
  last.release();
  for (let i = 1; i <= 5; i++) records.get(i).store('x'.repeat(2 * 1024 * 1024));
  last.retain();
  assert.equal(last.needed, true, 'a few large late replies cannot exceed the character budget');
});

await test('rapid scrolling skips queued reads, releases images and reuses recent thumbnails', async () => {
  const { render, runChangedEffects, viewport, previews, settle, photos, classes } = await createClient();
  render();
  runChangedEffects();
  viewport.moveTo(['portrait']);
  await settle();
  assert.deepEqual(previews.map(p => p.assetId), ['portrait']);
  const images = () => classes(render(), 'phg-thumb').flatMap(photos).map(image => image.props.src);
  assert.equal(images().length, 1);
  assert.match(images()[0], /portrait\/thumbnail$/);
  viewport.moveTo(['landscape']);
  await settle();
  assert.equal(images().length, 1);
  assert.match(images()[0], /landscape\/thumbnail$/);
  viewport.moveTo(['portrait']);
  await settle();
  assert.deepEqual(previews.map(p => p.assetId), ['portrait', 'landscape']);
  assert.match(images()[0], /portrait\/thumbnail$/);
});

await test('photo surfaces avoid animated hover backgrounds and expensive cover filters', async () => {
  const css = await fs.readFile(new URL('../src/client/workflow.css', import.meta.url), 'utf8');
  const studio = await fs.readFile(new URL('../src/client/studio.css', import.meta.url), 'utf8');
  assert.match(css, /:not\(\[role=switch\], \.phg-thumb,[^)]*\.ph-film-button/);
  assert.match(css, /:is\(button,select,summary\)\s*\{\s*transition:\s*none/);
  assert.doesNotMatch(studio, /\.ph-film-button:hover[^{}]*\{[^}]*filter:/);
});

await test('only saved standalone edits change gallery previews; grid and viewer independently switch sources', async () => {
  const task = (id, assetId, options = {}) => ({ id, name: id, revision: 5, currentId: 'v', direct: true,
    assetIds: [assetId], versions: [{ id: 'v', items: [{ assetId }] }],
    photoEdits: { [assetId]: { saved: { exposure: 0.3 }, savedEngine: 'art-camera', savedAt: 'one' } }, ...options });
  const { render, classes, button, settle, runChangedEffects, photos, previews, mainImages, view, live } =
    await createClient({ tasks: [task('saved', 'landscape'), task('selection', 'portrait', { direct: false }),
      task('stale', 'portrait', { stale: true }), task('unsaved', 'panorama', { photoEdits: { panorama: { messages: [{}] } } })] });
  const first = () => classes(render(), 'phg-thumb')[0];
  render(); runChangedEffects(); await settle();
  assert.equal(classes(render(), 'phg-edited').length, 1);
  assert.ok(photos(first())[0].props.src.endsWith('/edited-thumb'));
  assert.equal(previews.filter(p => p.method === 'savedThumbnail').length, 1);
  const request = previews.find(p => p.method === 'savedThumbnail');
  assert.equal(request.engine, 'art-camera');
  assert.equal(request.taskId, 'saved');
  assert.equal(request.settings, undefined);
  button(render(), '显示原图').props.onClick();
  assert.ok(photos(first())[0].props.src.endsWith('/landscape/thumbnail'));
  assert.ok(classes(render(), 'phg-edited')[0].children.includes('已修 · 原图'));
  button(render(), '显示已修').props.onClick();
  first().props.onDoubleClick();
  await settle();
  assert.ok(mainImages(view())[0].props.src.endsWith('/edited-detail'));
  button(view(), '查看原图').props.onClick();
  await settle();
  assert.ok(mainImages(view())[0].props.src.endsWith('/landscape/full'));
  button(view(), '查看已修').props.onClick();
  await settle();
  assert.ok(mainImages(view())[0].props.src.endsWith('/edited-detail'));
  assert.equal(live.size, 1);
  assert.ok(photos(first())[0].props.src.endsWith('/edited-thumb'));
});

await test('detail follows the desk and switching palettes keeps the open image, zoom and metadata', async () => {
  const { render, view, classes, button, mainImages, originalIds, settle } = await createClient();
  const tone = () => render().props['data-desk'];
  classes(render(), 'phg-thumb')[0].props.onDoubleClick();
  await settle();
  assert.equal(tone(), 'light');
  const src = mainImages(view())[0].props.src;
  classes(view(), 'pv-info')[0].props.onClick();
  classes(view(), 'pv-zoom')[0].children.at(-1).props.onClick();
  button(view(), '切换为深色').props.onClick();
  assert.equal(tone(), 'dark');
  assert.equal(classes(view(), 'phg-evidence').length, 1);
  assert.equal(classes(view(), 'pv-canvas')[0].props['data-zoomed'], true);
  assert.equal(mainImages(view())[0].props.src, src);
  assert.deepEqual(originalIds(), ['landscape']);
  button(view(), '关闭大图').props.onClick();
  assert.equal(tone(), 'dark');
  assert.ok(button(render(), '切换为浅色'));
});

await test('mounted edited cards keep their cached image when a long gallery evicts it', async () => {
  const source = await fs.readFile(new URL('../src/client/output.js', import.meta.url), 'utf8');
  let state;
  const { OutputThumbnail, savedPreviewKey } = vm.runInNewContext(source + '\n({OutputThumbnail,savedPreviewKey})', {
    h: (type, props) => ({ type, props }), useEffect: () => {}, useRef: () => ({}),
    useState: init => [state ??= typeof init === 'function' ? init() : init, () => {}],
  });
  const props = { task: { id: 'saved', revision: 1, photoEdits: { a: { savedAt: '1', saved: { exposure: 1 } } } },
    pictures: { cache: new Map() }, assetId: 'a', scanId: 's', versionId: 'v1', engine: 'quick', say: zh => zh };
  props.pictures.cache.set(savedPreviewKey(props), 'preview');
  assert.equal(OutputThumbnail(props).props.src, 'preview');
  props.pictures.cache.clear();
  assert.equal(OutputThumbnail(props).props.src, 'preview');
  props.task.photoEdits.a.savedAt = '2';
  assert.equal(OutputThumbnail(props).props.src, undefined, 'do not reuse the old preview for another edit');
});

await test('gallery keeps navigation, search and filters together above scrollable groups', async () => {
  const center = { scrollTop: 0 };
  const { render, classes, button } = await createClient({ center });
  const controls = () => classes(render(), 'ps-library-tools')[0];
  for (const name of ['ps-library-top', 'phg-composer', 'phg-commands']) {
    assert.equal(classes(controls(), name).length, 1);
  }
  assert.equal(classes(controls(), 'phg-group').length, 0);
  center.scrollTop = 5600;
  button(render(), '筛选条件').props.onClick();
  assert.equal(classes(controls(), 'phg-filters').length, 1);
  assert.equal(center.scrollTop, 5600, 'opening filters keeps the browsing position');
  button(render(), '仅 JPEG').props.onClick();
  assert.equal(center.scrollTop, 0, 'new results start at the first matching photo');
  center.scrollTop = 1200;
  button(render(), '建议记录').props.onClick();
  assert.equal(center.scrollTop, 0, 'review history is brought into view');
  const css = await fs.readFile(new URL('../src/client/studio.css', import.meta.url), 'utf8');
  assert.match(css, /\.ps-library-tools\s*\{[^}]*position:\s*sticky;\s*top:\s*0;/);
  assert.match(css, /\.phg-group-head\s*\{[^}]*top:\s*var\(--gallery-tools-height\)/);
});

await test('large album summary distinguishes the loaded sample from all supported files', async () => {
  const { render, classes } = await createClient({ supportedCount: 1503 });
  const [title] = classes(render(), 'ps-library-title');
  const [note] = classes(title, 'ps-note');
  assert.ok(note.children.at(-1).children.includes('识别到 1503 个文件，已载入前 3 个'));
});

await test('a fresh shoot opens on the brief, previews a date scope, and requires an explicit AI action', async () => {
  const { render, classes, button, walk, analyses } = await createClient({ home: true });
  const brief = () => classes(render(), 'ph-brief')[0].children[0].props;
  const ask = () => walk(render(), n => n.type === 'button' &&
    n.children.some(child => child.children?.includes('AI 选片')))[0].props;
  assert.equal(classes(render(), 'phg-grid').length, 0);
  assert.equal(ask().disabled, true);
  assert.ok(classes(render(), 'ps-notice')[0].children.includes('AI 会查看 3 张缩略图，不发送原图。'));
  brief().onChange({ target: { value: '从2026年4-5月选两张' } });
  assert.equal(ask().disabled, true);
  await ask().onClick();
  assert.deepEqual(analyses, []);
  brief().onChange({ target: { value: '从2026年12月选两张' } });
  await ask().onClick();
  assert.equal(analyses[0].assetIds.length, 3);
  assert.equal(analyses[0].withImages, true);
  assert.ok(button(render(), '自己选片'));
});

await test('photo sharing notice and actual upload scope agree for partial reuse, full reuse, recheck and opt-out', async () => {
  const ids = ['portrait', 'landscape', 'panorama'];
  for (const known of [ids.slice(0, 2), ids]) {
    const entries = known.map(id => [id, ['coast']]);
    const modelStatus = { mode: 'vision', model: 'test-only', visualIndex: { model: 'fake', batchSize: 48, entries } };
    const { render, classes, walk, button, analyses } = await createClient({ home: true, modelStatus });
    const summary = () => classes(render(), 'ps-notice')[0].children[0];
    const details = () => classes(render(), 'ps-assistant')[0];
    const toggles = () => walk(details(), n => n.type === 'input' && n.props.type === 'checkbox');
    const submit = () => classes(render(), 'ph-brief-actions')[0].children.at(-1).props.onClick();
    assert.equal(details().type, 'details');
    assert.ok(!details().props.open);
    assert.equal(walk(classes(render(), 'ph-brief')[0], n => n.props.type === 'checkbox').length, 0);
    assert.doesNotMatch(summary(), /test-only|复用|新传|模型调用/);
    assert.match(summary(), known.length === 3 ? /这次不发送图片/ : /剩下 1 张/);
    button(render(), '发朋友圈').props.onClick();
    assert.equal(analyses.length, 0);
    await submit();
    assert.deepEqual([...analyses[0].visualPlan.uploadIds], ids.filter(id => !known.includes(id)));
    toggles()[1].props.onChange({ target: { checked: true } });
    assert.match(summary(), /查看 3 张缩略图/);
    await submit();
    assert.equal(analyses[1].visualPlan, undefined);
    assert.equal(analyses[1].withImages, true);
    toggles()[0].props.onChange({ target: { checked: false } });
    assert.match(summary(), /不发送图片或画面描述/);
    await submit();
    assert.equal(analyses[2].visualPlan, undefined);
    assert.equal(analyses[2].withImages, false);
  }
});

await test('a missing model leaves manual selection available and explains why AI is disabled', async () => {
  const { render, classes, button } = await createClient({ home: true, modelStatus: { mode: 'missing' } });
  button(render(), '发朋友圈').props.onClick();
  assert.match(classes(render(), 'ps-notice')[0].children[0], /未配置默认模型/);
  assert.equal(classes(render(), 'ph-brief-actions')[0].children.at(-1).props.disabled, true);
  assert.equal(button(render(), '自己选片').props.disabled, false);
});

await test('review budget defaults to quick, respects image opt-out and does not repeat an expensive mode automatically', async () => {
  const { render, classes, button, walk, analyses } = await createClient({ home: true });
  const submit = () => walk(render(), n => n.type === 'button' && n.children.some(c => c.children?.includes('AI 选片')))[0].props.onClick();
  const select = () => classes(render(), 'ps-method')[0];
  const choose = value => select().props.onChange({ target: { value } });
  const mode = () => select().props.value;
  const toggle = checked => classes(render(), 'ps-privacy')[0].children[0].props.onChange({ target: { checked } });
  assert.equal(mode(), 'quick');
  button(render(), '发朋友圈').props.onClick();
  choose('fine');
  assert.equal(mode(), 'fine');
  assert.match(classes(render(), 'ps-notice')[0].children[0], /较大缩略图/);
  assert.equal(analyses.length, 0);
  await submit();
  assert.equal(analyses[0].reviewMode, 'fine');
  assert.equal(mode(), 'quick');
  choose('full');
  await submit();
  assert.equal(analyses[1].reviewMode, 'full');
  assert.equal(mode(), 'quick');
  toggle(false);
  assert.equal(select().children.find(n => n.props.value === 'fine').props.disabled, true);
  assert.match(classes(render(), 'ps-notice')[0].children[0], /不发送图片或画面描述/);
  await submit();
  assert.equal(analyses[2].withImages, false);
  assert.equal(analyses[2].reviewMode, 'quick');
});

await test('local scene hits stay ranked, work without a model provider and never submit AI requests', async () => {
  const { render, classes, button, walk, analyses, settle } = await createClient({
    modelStatus: { mode: 'missing' },
    semanticSearch({ assetIds, query }) {
      assert.deepEqual([...assetIds], ['landscape', 'portrait', 'panorama']);
      assert.equal(query, '海边的灯塔');
      return { ids: ['portrait', 'landscape'], compared: 3 };
    },
  });
  const input = () => walk(render(), n => n.props['aria-label'] === '筛选照片')[0].props;
  input().onChange({ target: { value: '海边的灯塔' } });
  await button(render(), '按画面搜').props.onClick();
  await settle();
  const labels = () => classes(render(), 'phg-thumb').map(item => item.props['aria-label']);
  assert.deepEqual(labels(), ['portrait.JPG', 'landscape.JPG']);
  button(render(), '退出搜图').props.onClick();
  assert.equal(labels().length, 3);
  input().onKeyDown({ key: 'Enter', preventDefault() {} });
  await settle();
  button(render(), '用这批照片创作').props.onClick();
  assert.match(JSON.stringify(classes(render(), 'ph-range-trigger')[0].children), /2 张照片/);
  assert.equal(analyses.length, 0);
});

await test('gallery search stays local, hands off a frozen subset, and preserves image opt-out', async () => {
  const { render, classes, button, walk, analyses } = await createClient();
  const search = () => walk(render(), n => n.props['aria-label'] === '筛选照片')[0].props;
  const enter = value => {
    search().onChange({ target: { value } });
    search().onKeyDown({ key: 'Enter', preventDefault() {} });
  };
  enter('portrait');
  assert.equal(classes(render(), 'phg-real-card').length, 1);
  button(render(), '清除筛选').props.onClick();
  enter('2026-12-03');
  assert.equal(classes(render(), 'phg-real-card').length, 1);
  button(render(), '清除筛选').props.onClick();
  button(render(), '全部收起').props.onClick();
  button(render(), '只选这天 2026-12-02').props.onClick();
  walk(render(), n => n.type === 'button' && n.children.some(child => child.children?.includes('用所选照片创作')))[0].props.onClick();
  const attach = () => classes(render(), 'ps-privacy')[0];
  assert.ok(classes(render(), 'ps-notice')[0].children.includes('AI 会查看 1 张缩略图，不发送原图。'));
  assert.equal(analyses.length, 0);
  classes(render(), 'ph-brief')[0].children[0].props.onChange({ target: { value: '选一张最好看的' } });
  const ask = () => walk(render(), n => n.type === 'button' &&
    n.children.some(child => child.children?.includes('AI 选片')))[0].props.onClick();
  await ask();
  assert.equal(analyses[0].withImages, true);
  assert.deepEqual([...analyses[0].assetIds], ['portrait']);
  attach().children[0].props.onChange({ target: { checked: false } });
  classes(render(), 'ph-range-trigger')[0].props.onClick();
  button(render(), '恢复全部').props.onClick();
  await ask();
  assert.equal(analyses[1].withImages, false);
  assert.equal(analyses[1].assetIds.length, 3);
});

await test('choosing a purpose preserves an explicit date range, suggests a name and never submits', async () => {
  const { render, classes, button, analyses, walk } = await createClient({ home: true });
  const brief = () => classes(render(), 'ph-brief')[0].children[0].props;
  brief().onChange({ target: { value: '2026年12月' } });
  button(render(), '发朋友圈').props.onClick();
  assert.match(brief().value, /^2026年12月，挑 3 张/);
  button(render(), '自己选片').props.onClick();
  const fields = walk(render(), n => n.type === 'input');
  assert.ok(fields.find(el => el.props.maxLength === 80).props.value);
  assert.equal(walk(render(), n => n.props?.['aria-label'] === '选片数量')[0].props.value, 3);
  assert.equal(classes(render(), 'ps-option').length, 3, 'choose directly without an intermediate task form');
  assert.equal(analyses.length, 0);
});

await test('direct gallery grouping retains Ctrl click order and lets the user reverse it without a model', async () => {
  const { render, classes, button, analyses } = await createClient();
  button(render(), 'portrait.JPG').props.onClick({});
  button(render(), 'landscape.JPG').props.onClick({ ctrlKey: true });
  button(render(), '直接用这 2 张').props.onClick();
  const ids = () => classes(render(), 'pp-mini').map(item => item.props['data-thumbnail']);
  assert.deepEqual(ids(), ['portrait', 'landscape']);
  button(render(), '前移第 2 张').props.onClick();
  assert.deepEqual(ids(), ['landscape', 'portrait']);
  assert.equal(button(render(), '保存这一版').props.disabled, false);
  assert.equal(analyses.length, 0);
});

await test('manual creation inherits the disclosed RAW subset and never invokes a model', async () => {
  const { render, classes, button, analyses } = await createClient({ home: true, raw: true });
  button(render(), '挑 RAW 精修').props.onClick();
  assert.ok(classes(render(), 'ps-notice')[0].children.includes('AI 会查看 1 张缩略图，不发送原图。'));
  button(render(), '自己选片').props.onClick();
  assert.equal(classes(render(), 'ps-option').length, 1);
  assert.equal(button(render(), '保存这一版').props.disabled, true);
  button(render(), 'landscape.RW2').props.onClick();
  assert.equal(button(render(), '保存这一版').props.disabled, false);
  assert.equal(analyses.length, 0);
});

await test('regrouping unchanged rows and reopening dates observes the replacement thumbnail cards', async () => {
  const { render, runChangedEffects, viewport, classes, button, previews, settle } = await createClient({ visible: ['landscape'] });
  async function show(ids, action) {
    if (action) button(render(), action).props.onClick();
    viewport.ids = ids;
    render();
    runChangedEffects();
    await settle();
    return render();
  }
  await show(['landscape']);
  assert.deepEqual(previews.map(p => p.assetId), ['landscape']);
  await show(['portrait'], '全部');
  assert.deepEqual(previews.map(p => p.assetId), ['landscape', 'portrait']);
  await show(['landscape'], '拍摄日期');
  classes(render(), 'phg-thumb')[0].props.onClick({});
  let tree = await show([], '全部收起');
  assert.equal(classes(tree, 'phg-real-card').length, 0);
  assert.ok(button(tree, '查看照片'), 'folding only changes visibility');
  assert.equal(button(tree, '展开 2026-12-01').props['aria-expanded'], false);
  tree = await show(['panorama'], '展开 2026-12-01');
  assert.equal(classes(tree, 'phg-real-card').length, 1);
  assert.equal(button(tree, '收起 2026-12-01').props['aria-expanded'], true);
  assert.deepEqual(previews.map(p => p.assetId), ['landscape', 'portrait', 'panorama']);
  await show([], '收起 2026-12-01');
  tree = await show(['landscape', 'portrait'], '全部展开');
  assert.equal(classes(tree, 'phg-real-card').length, 3);
  assert.equal(previews.length, 3, 'previously loaded thumbnails are reused');
  assert.ok(previews.every(p => p.size === 'thumbnail'));
});

await test('selecting stays on the thumbnail grid; opening loads the full JPEG and paging waits for the last shot', async () => {
  const { render, hold, previews, originalIds, delayedOriginals, classes, walk, button, runEffects,
    live, view, checkMain, photos, settle, delays } = await createClient();
  let tree = render();
  assert.equal(classes(tree, 'phg-real-card').length, 3);
  assert.equal(classes(tree, 'phg-thumb').length, 3);
  assert.equal(button(tree, '加载缩略预览'), undefined);
  runEffects();
  await new Promise(setImmediate);
  tree = render();
  assert.deepEqual(previews.map(p => p.size), ['thumbnail', 'thumbnail', 'thumbnail'], 'a grid error must not request an original JPEG');
  assert.equal(view(), undefined);
  const [firstCard] = classes(tree, 'phg-thumb');
  assert.match(photos(firstCard)[0].props.src, /landscape\/thumbnail$/);
  firstCard.props.onClick({});
  assert.equal(view(), undefined, 'one click only selects');
  assert.ok(button(render(), '查看照片'));
  assert.deepEqual(originalIds(), []);
  hold.original = true;
  firstCard.props.onDoubleClick();
  assert.deepEqual(originalIds(), ['landscape'], 'open immediately without a timer');
  const modal = view();
  assert.equal(modal.props.role, 'dialog');
  assert.equal(modal.props['aria-modal'], true);
  assert.equal(classes(modal, 'phg-thumb').length, 0, 'thumbnail crop cannot affect viewer zoom');
  assert.equal(classes(modal, 'pv-loading').length, 1);
  assert.equal(button(modal, '上一张').props.disabled, true);
  checkMain(); // No fallback to an already cached thumbnail.
  const strip = photos(classes(modal, 'pv-strip')[0]);
  assert.equal(strip.length, 2, 'the failed panorama thumbnail stays a placeholder');
  assert.ok(strip.every(node => node.props.src.endsWith('/thumbnail')));

  button(modal, '下一张').props.onClick();
  assert.ok(walk(view(), node => node.type === 'strong' && node.children.includes('portrait.JPG')).length);
  assert.equal(delayedOriginals[0].signal.aborted, true);
  assert.deepEqual(delays(), [100]);
  button(view(), '上一张').props.onClick();
  delayedOriginals[0].resolve();
  await new Promise(setImmediate);
  checkMain(); // A late reply for the same file must not win after navigating away and back.
  button(view(), '下一张').props.onClick();
  assert.deepEqual(delays(), [100], 'only the latest page timer remains');
  assert.deepEqual(originalIds(), ['landscape']);
  hold.original = false;
  await settle();
  assert.deepEqual(originalIds(), ['landscape', 'portrait']);
  checkMain('portrait');
  view().props.onKeyDown({ key: 'ArrowRight', preventDefault() {} });
  assert.deepEqual(delays(), [100]);
  checkMain();
  await settle();
  assert.equal(button(view(), '下一张').props.disabled, true);
  checkMain('panorama'); // An unsuccessful thumbnail does not block full-size loading.
  view().props.onKeyDown({ key: 'ArrowRight', preventDefault() {} });
  assert.ok(walk(view(), node => node.type === 'strong' && node.children.includes('panorama.JPG')).length);
  assert.deepEqual(delays(), []);
  view().props.onKeyDown({ key: 'ArrowLeft', preventDefault() {} });
  assert.equal(live.size, 0);
  button(view(), '关闭大图').props.onClick();
  await settle();
  assert.equal(view(), undefined);
  assert.deepEqual(originalIds(), ['landscape', 'portrait', 'panorama'], 'closing cancels delayed navigation');
});

await test('comparison starts both full JPEGs, closes pending reads, and never retains late responses', async () => {
  const { render, hold, originalIds, delayedOriginals, classes, button, view, checkMain, live } = await createClient();
  classes(render(), 'phg-thumb')[0].props.onClick({ ctrlKey: false });
  classes(render(), 'phg-thumb')[1].props.onClick({ ctrlKey: true });
  const compare = button(render(), '对比两张');
  assert.equal(Boolean(compare.props.disabled), false);
  hold.original = true;
  compare.props.onClick();
  assert.equal(classes(view(), 'phg-view').length, 2);
  assert.deepEqual(originalIds(), ['landscape', 'portrait']);
  checkMain();
  delayedOriginals[0].resolve();
  await new Promise(setImmediate);
  checkMain('landscape');
  button(view(), '关闭大图').props.onClick();
  assert.equal(live.size, 0);
  assert.equal(delayedOriginals[1].signal.aborted, true);
  delayedOriginals[1].resolve();
  await new Promise(setImmediate);
  assert.equal(live.size, 0);
  assert.equal(view(), undefined);
});

await test('Enter opens only the filtered photo and a failed image can retry without showing a thumbnail', async () => {
  const { render, view, classes, walk, button, originalIds, mainImages, checkMain, live, runEffects } = await createClient();
  render();
  runEffects();
  await new Promise(setImmediate);
  button(render(), '筛选条件').props.onClick();
  walk(render(), node => node.type === 'input' && node.props.type === 'search')[0].props.onChange({ target: { value: 'portrait' } });
  const cards = classes(render(), 'phg-thumb');
  assert.equal(cards.length, 1);
  let prevented = false;
  cards[0].props.onKeyDown({ key: 'Enter', preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(originalIds(), ['portrait']);
  await new Promise(setImmediate);
  assert.equal(button(view(), '上一张').props.disabled, true);
  assert.equal(button(view(), '下一张').props.disabled, true);
  checkMain('portrait');
  const failed = mainImages(view())[0];
  failed.props.onError();
  checkMain();
  const retry = button(view(), '重试');
  retry.props.onClick();
  retry.props.onClick();
  assert.deepEqual(originalIds(), ['portrait', 'portrait'], 'duplicate attempts share the active request');
  await new Promise(setImmediate);
  checkMain('portrait');
  failed.props.onError();
  checkMain('portrait'); // A stale browser error cannot remove the replacement URL.
  button(view(), '关闭大图').props.onClick();
  assert.equal(live.size, 0);
});

await test('the grid and fullscreen viewer keep separate contain rules', async () => {
  const css = await fs.readFile(new URL('../src/client/workflow.css', import.meta.url), 'utf8');
  assert.match(css, /\.phg-thumb \{[^}]*aspect-ratio:[^}]*overflow: hidden/);
  assert.match(css, /\.phg-thumb img \{[^}]*object-fit: contain/);
  const viewer = await fs.readFile(new URL('../src/client/viewer.css', import.meta.url), 'utf8');
  assert.match(viewer, /\.phg-modal \{[^}]*position: absolute;\s*inset: 0;/);
  assert.match(viewer, /\.pv-canvas > \* \{[^}]*object-fit: contain/);
});

await test('a stale DSH host gives restart instructions instead of a broken retry loop', async () => {
  const { render, walk, button, classes } = await createClient({ outdated: true });
  const tree = render();
  const warning = walk(tree, node => node.props.role === 'alert')[0];
  assert.match(warning.children[0], /应用 → 退出/);
  assert.doesNotMatch(warning.children[0], /Unknown Photograph operation/);
  assert.equal(button(warning, '重试'), undefined);
  assert.equal(classes(tree, 'ps-new')[0].props.disabled, true);
  assert.equal(classes(tree, 'phg-thumb').length, 3);
});

await test('mixed albums open full JPEGs and cancelled RAW renders cannot replace the next photo', async () => {
  const { render, hold, decodes, originalIds, classes, button, runEffects, live, settle, view,
    mainImages, checkMain, delays } = await createClient({ raw: true });
  const cards = classes(render(), 'phg-thumb');
  runEffects();
  await new Promise(setImmediate);
  cards[0].props.onClick({});
  assert.equal(view(), undefined);
  assert.deepEqual(originalIds(), []);
  button(render(), '查看照片').props.onClick();
  assert.deepEqual(originalIds(), ['landscape']);
  await new Promise(setImmediate);
  checkMain('landscape');
  assert.equal(button(view(), '解码 RAW'), undefined, 'full rendering stays out of normal viewing');
  button(view(), '照片信息').props.onClick();
  assert.equal(decodes.length, 0);
  hold.raw = true;
  button(view(), '解码 RAW').props.onClick();
  assert.ok(button(view(), '取消解码'));
  button(view(), '下一张').props.onClick();
  assert.equal(live.size, 0);
  assert.equal(decodes[0].signal.aborted, true);
  assert.deepEqual(delays(), [100]);
  await settle();
  checkMain('portrait');
  assert.deepEqual(originalIds(), ['landscape', 'portrait'], 'the JPEG in a mixed sequence uses its full preview');
  decodes[0].resolve();
  await new Promise(setImmediate);
  checkMain('portrait');
  button(view(), '上一张').props.onClick();
  assert.equal(button(view(), '解码 RAW').props.disabled, true, 'wait for the embedded preview before offering full rendering');
  await settle();
  checkMain('landscape');
  assert.equal(decodes.length, 1);
  hold.raw = false;
  await button(view(), '解码 RAW').props.onClick();
  const decoded = mainImages(view())[0].props.src;
  assert.match(decoded, /decoded$/);
  assert.deepEqual([...live], [decoded]);
  button(view(), '返回预览').props.onClick();
  assert.equal(live.size, 0);
  assert.deepEqual(originalIds(), ['landscape', 'portrait', 'landscape', 'landscape']);
  await settle();
  checkMain('landscape');
  button(view(), '关闭大图').props.onClick();
  assert.equal(live.size, 0);
});

await test('RW2 paging and filmstrip skip intermediate frames and cancel pending reads on close', async () => {
  const { render, classes, button, decodes, live, settle, originalIds, hold, delayedOriginals,
    view, checkMain, delays } = await createClient({ rawSet: true });
  const click = name => button(view(), name).props.onClick();
  classes(render(), 'phg-thumb')[0].props.onDoubleClick();
  assert.deepEqual(originalIds(), ['landscape']);
  await new Promise(setImmediate);
  checkMain('landscape');
  view().props.onKeyDown({ key: 'ArrowRight', preventDefault() {} });
  click('下一张');
  assert.equal(live.size, 0);
  assert.deepEqual(delays(), [100]);
  await settle();
  assert.deepEqual(originalIds(), ['landscape', 'panorama']);
  checkMain('panorama');
  hold.original = true;
  click('portrait.RW2');
  assert.deepEqual(delays(), [100]);
  assert.equal(delayedOriginals.length, 0);
  await settle();
  assert.equal(delayedOriginals.length, 1);
  assert.equal(delayedOriginals[0].assetId, 'portrait');
  click('上一张');
  assert.ok(delayedOriginals[0].signal.aborted);
  delayedOriginals[0].resolve();
  hold.original = false;
  await settle();
  assert.deepEqual(originalIds(), ['landscape', 'panorama', 'portrait', 'landscape']);
  checkMain('landscape');
  click('landscape.RW2');
  assert.deepEqual(delays(), [], 'clicking the current filmstrip entry leaves its URL intact');
  checkMain('landscape');
  click('portrait.RW2');
  click('panorama.RW2');
  await settle();
  checkMain('panorama');
  click('上一张');
  click('关闭大图');
  await settle();
  assert.equal(live.size, 0);
  assert.deepEqual(originalIds(), ['landscape', 'panorama', 'portrait', 'landscape', 'panorama']);
  assert.equal(decodes.length, 0);
});

await test('only the single viewer can render RAW, replacing a preview and closing comparison release all URLs', async () => {
  const { render, classes, button, live, decodes, originalIds, view, checkMain } = await createClient({ raw: true });
  const cards = () => classes(render(), 'phg-thumb');
  cards()[0].props.onDoubleClick();
  await new Promise(setImmediate);
  checkMain('landscape');
  const [first] = live;
  view().props.onKeyDown({ key: 'i', preventDefault() {} });
  await button(view(), '解码 RAW').props.onClick();
  assert.equal(live.has(first), false);
  assert.equal(live.size, 1);
  button(view(), '关闭大图').props.onClick();
  assert.equal(live.size, 0);
  cards()[0].props.onClick({});
  cards()[1].props.onClick({ ctrlKey: true });
  button(render(), '对比两张').props.onClick();
  assert.deepEqual(originalIds(), ['landscape', 'landscape', 'portrait']);
  await new Promise(setImmediate);
  checkMain('landscape', 'portrait');
  button(view(), '照片信息').props.onClick();
  assert.equal(button(view(), '解码 RAW'), undefined);
  assert.equal(decodes.length, 1);
  button(view(), '关闭大图').props.onClick();
  assert.equal(live.size, 0);
});
