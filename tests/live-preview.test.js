import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { PHOTO_CONTROLS, photoSettings, usesArt } from '../src/shared/adjustments.js';
import { hasRaw } from '../src/shared/tasks.js';
import * as preview from '../src/shared/live-preview.js';

const { ART_SETTLE_MS, makeLivePreview } = preview;

test('live preview starts at the rendered settings and never compounds slider changes', () => {
  const pixels = Uint8ClampedArray.of(30, 30, 30, 42, 140, 99, 76, 255, 215, 215, 215, 255);
  const baseline = photoSettings({ exposure: .6, warmth: 23, shadows: 11, saturation: 25 });
  const draw = makeLivePreview(baseline), output = pixels.slice(), original = pixels.slice();
  const render = patch => { draw(pixels, output, photoSettings({ ...baseline, ...patch })); return output.slice(); };
  assert.deepEqual(render({}), pixels);
  const up = render({ exposure: 1 });
  assert.ok(up[5] > pixels[5]);
  assert.ok(render({ exposure: 0 })[5] < pixels[5]);
  assert.ok(render({ highlights: -40 })[8] < pixels[8]);
  assert.ok(render({ shadows: 40 })[0] > pixels[0]);
  assert.ok(render({ contrast: 40 })[0] < pixels[0]);
  const warmer = render({ warmth: 90 });
  assert.ok(warmer[0] > warmer[2]);
  const grey = render({ saturation: -100 });
  assert.equal(grey[4], grey[6]);
  assert.equal(grey[3], 42);
  assert.deepEqual(render({ exposure: 1 }), up);
  assert.deepEqual(render({}), original);
  assert.deepEqual(pixels, original);
});

// Drive the actual editor's effects with a virtual paint clock. No Chromium,
// ART, or photo files are required for these timing regressions in CI.
const editor = await readFile(new URL('../src/client/retouch.js', import.meta.url), 'utf8');
const plan = await readFile(new URL('../src/client/edit-plan.js', import.meta.url), 'utf8');
const sequenceUI = await readFile(new URL('../src/client/sequence.js', import.meta.url), 'utf8');

test('editing separator captures only its own drag, coalesces updates and resets independently of the photo', () => {
  const panelWidth = { current: null };
  let current, captured, writes = 0, pending = null;
  const separator = vm.runInNewContext(editor + '\nEditorSeparator', {
    h: (_, props) => props, useEffect() {}, useRef: value => ({ current: value }),
    requestAnimationFrame(callback) { assert.equal(pending, null); pending = callback; return 1; },
    cancelAnimationFrame() { pending = null; },
  })({ panelWidth, say: cn => cn });
  const node = separator.ref.current = {
    dataset: {}, nextElementSibling: { get offsetWidth() { return panelWidth.current ?? 438; } },
    parentElement: { clientWidth: 1600, style: {
      setProperty(key, value) { assert.equal(key, '--pe-panel-width'); current = value; writes++; },
      removeProperty(key) { assert.equal(key, '--pe-panel-width'); current = undefined; },
    } },
    setPointerCapture(id) { captured = id; }, hasPointerCapture: id => id === captured,
    releasePointerCapture() { captured = null; },
  };
  const event = (clientX, pointerId = 1) => ({ currentTarget: node, button: 0, clientX, pointerId });
  separator.onPointerMove(event(100));
  assert.equal(pending, null);
  separator.onPointerDown(event(950));
  separator.onPointerMove(event(450, 2));
  assert.equal(pending, null);
  separator.onPointerMove(event(900));
  separator.onPointerMove(event(750));
  assert.equal(writes, 0);
  pending(); pending = null;
  assert.equal(writes, 1);
  assert.equal(current, '638px');
  separator.onPointerUp(event(730));
  assert.equal(captured, null);
  assert.equal(current, '658px');
  separator.onPointerDown(event(730));
  separator.onPointerMove(event(900));
  separator.onPointerCancel(event(900));
  assert.equal(current, '658px');
  assert.equal(pending, null);
  const key = key => separator.onKeyDown({ currentTarget: node, key, preventDefault() {}, stopPropagation() {} });
  key('ArrowRight');
  assert.equal(current, '648px');
  key('Home');
  assert.equal(current, '320px');
  node.parentElement.clientWidth = 790;
  key('End');
  assert.equal(current, '429px');
  separator.onDoubleClick();
  assert.equal(current, undefined);
  assert.equal(panelWidth.current, null);
});

test('sync review follows film order, uses the target’s own before values, and does not count failed loads', () => {
  const state = [];
  let cursor;
  const h = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat().filter(Boolean) });
  const review = vm.runInNewContext(sequenceUI + '\nSyncReview', {
    h, photoSettings, editChanges() {}, useRef: () => ({}), useEffect() {},
    row: (className, ...kids) => h('div', { className }, ...kids),
    button: (text, onClick, rest) => h('button', { onClick, ...rest }, text),
    useState(value) {
      const i = cursor++;
      if (!(i in state)) state[i] = value;
      return [state[i], next => { state[i] = typeof next === 'function' ? next(state[i]) : next; }];
    },
  });
  const task = { id: 'task', currentId: 'v', revision: 2, lastSync: { ids: ['c', 'a'] },
    photoEdits: {
      a: { savedEngine: 'art-camera', saved: { warmth: 8 }, savedBefore: { warmth: -5 } },
      c: { saved: { warmth: 8 }, savedBefore: { warmth: 3 } },
    } };
  const draw = () => {
    cursor = 0;
    const screen = review({ sequence: { ids: ['a', 'b', 'c'], scanId: 'scan', label: id => id },
      task, say: zh => zh, word: (_, text) => text });
    const [head, stage, , foot] = screen.children;
    return { frames: stage.children.map(child => child.props), seen: head.children[1].children[0],
      compare: head.children[2].props.onClick, next: foot.children[2].props.onClick };
  };
  assert.equal(draw().frames.length, 1);
  assert.equal(draw().frames[0].base.assetId, 'a');
  draw().frames[0].settled(false);
  assert.equal(draw().seen, '已看 0 / 2');
  draw().frames[0].settled(true);
  draw().frames[0].settled(true);
  assert.equal(draw().seen, '已看 1 / 2');
  draw().compare();
  assert.equal(draw().frames[1].tone.warmth, -5);
  assert.equal(draw().frames[1].base.engine, 'art-camera');
  draw().next();
  assert.equal(draw().frames[0].base.assetId, 'c');
  assert.equal(draw().frames[1].tone.warmth, 3);
  assert.equal(draw().frames[1].waiting, true);
  draw().frames[0].settled(true);
  assert.equal(draw().frames[1].waiting, false);
  assert.equal(draw().seen, '已看 2 / 2');
});

// Deliver a finished preview directly to the editor. No image, model or desktop
// is needed to check which actions are offered and what they do to a draft.
function editorTools({ saved, save, sequence, messages = [], sample = false, missing = false, artVersion = '1.26',
  artTarget = 'win32-x64', pair = 'raw-only', hasPreview = true } = {}) {
  let cursor;
  const hooks = [];
  const h = (type, props, ...kids) => ({ type, props: props ?? {}, children: kids.flat(Infinity).filter(Boolean) });
  const render = vm.runInNewContext(plan + '\n' + sequenceUI + '\n' + editor + '\nPhotoEditor', {
    h, PHOTO_CONTROLS, photoSettings, hasRaw, usesArt, t: k => k,
    row: (className, ...kids) => h('div', { className }, ...kids),
    button: (label, onClick, props) => h('button', { onClick, ...props }, label),
    useEffect() {}, useMemo: fn => fn(),
    useRef(value) { return hooks[cursor++] ??= { current: value }; },
    useState(value) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = value;
      return [hooks[i], next => { hooks[i] = typeof next === 'function' ? next(hooks[i]) : next; }];
    },
  });
  const session = { photoTone: photoSettings({ exposure: .25 }), photoBefore: photoSettings({ exposure: .1 }), engine: artVersion ? 'art' : 'quick' };
  const entry = { messages, saved, savedEngine: 'art', savedBefore: photoSettings() };
  // Closed native dialogs are not part of the interactive surface.
  function tree(node) { return node?.children && node.type !== 'dialog' ? [node, ...node.children.flatMap(tree)] : []; }
  function nodes() {
    cursor = 0;
    return tree(render({ save, sequence, data: { scanId: sample ? 'sample' : 'test' }, task: { id: 't', photoEdits: { a: entry } },
      item: { assetId: 'a', hasPreview, pair, files: [] }, version: { id: 'v1' }, missing,
      patch: delta => Object.assign(session, delta), draft: '', values: session.photoTone, before: session.photoBefore,
      say: zh => zh, word: (_, text) => text, controls: () => null, engine: session.engine, artVersion, artTarget,
      hideArtHelp: session.hide, setHideArtHelp: hide => { session.hide = hide; },
      refreshArt: keep => { session.preserve = keep; },
      askPhoto: () => assert.fail('opening a tool must not send a request') }));
  }
  function find(label) { return nodes().find(n => n.type === 'button' && (n.children.includes(label) || n.props['aria-label'] === label)); }
  return { session, nodes, find, click(label) {
    const b = find(label);
    assert.ok(b && !b.props.disabled, label);
    b.props.onClick();
  }, frame(trial) {
    const { report, frameKey } = nodes().find(n => n.props.frameKey && !n.props.comparison).props;
    report({ key: frameKey, trial, ratio: 1 });
  } };
}

test('save and advance waits for a successful write and never hijacks a slider arrow', async () => {
  const calls = [];
  let succeed = false;
  const sequence = { ids: ['a', 'b'], index: 0, move: (id, result) => calls.push([id, result.revision]) };
  const ui = editorTools({ sequence, save: async () => succeed && { revision: 3 } });
  const onKey = ui.nodes()[0].props.onKeyDown;
  onKey({ key: 'ArrowRight', target: { closest: query => query === 'input' },
    preventDefault() { assert.fail('arrow belongs to the slider'); } });
  const saveNext = () => ui.nodes().find(node => node.props.saveNext).props.saveNext();
  await saveNext();
  assert.deepEqual(calls, []);
  ui.frame(null);
  await saveNext();
  assert.deepEqual(calls, []);
  succeed = true;
  await saveNext();
  assert.deepEqual(calls, [['b', 3]]);
});

test('using a previous saved tone is a reversible preview without changing its source', () => {
  const previous = photoSettings({ warmth: -7, exposure: .85 });
  const ui = editorTools({ sequence: { ids: ['b', 'a'], index: 1, previous } });
  ui.frame(null);
  ui.click('沿用上一张');
  assert.equal(ui.session.photoTone.exposure, .85);
  assert.equal(ui.session.photoTone.warmth, -7);
  assert.equal(ui.session.photoBefore.exposure, .25);
  ui.frame(null);
  ui.click('撤销本轮');
  assert.equal(ui.session.photoTone.exposure, .25);
  assert.equal(previous.exposure, .85);
});

test('ART setup is optional for JPEG previews and only offers known official downloads for real RAW files', () => {
  const link = ui => ui.nodes().find(node => node.props.className === 'pe-download-art')?.props;
  for (const [target, file] of [
    ['win32-x64', 'ART_1.26.12_Win64.exe'], ['win32-arm64', 'ART_1.26.12_Windows_arm64.exe'],
    ['darwin-arm64', 'ART-1.26.12_macOS-15.8_arm64.dmg'], ['darwin-x64', 'ART-1.26.11_macOS-15.7_x64.dmg'],
  ]) {
    const ui = editorTools({ artTarget: target, artVersion: null, pair: 'paired' });
    const a = link(ui);
    assert.equal(a.target, '_blank');
    assert.equal(a.rel, 'noopener noreferrer');
    assert.ok(a.href.startsWith('https://github.com/artraweditor/ART/releases/download/') && a.href.endsWith('/' + file));
    ui.click('继续使用 JPEG 预览');
    assert.equal(link(ui), undefined);
    ui.click('启用 RAW 精修');
    ui.click('重新检测');
    assert.equal(ui.session.preserve, true);
    assert.equal(ui.session.photoTone.exposure, .25);
  }
  const raw = editorTools({ artTarget: 'unknown', artVersion: null, hasPreview: false });
  assert.equal(link(raw).href, 'https://artraweditor.github.io/Downloads.html');
  assert.equal(raw.find('继续使用 JPEG 预览'), undefined);
  assert.equal(link(editorTools({ artVersion: null, pair: 'jpeg-only' })), undefined);
  assert.equal(link(editorTools({ artVersion: null, sample: true })), undefined);
  assert.equal(link(editorTools()), undefined);
});

test('sliders, AI conversation and history are exclusive and preserve current settings', () => {
  const ui = editorTools();
  const visible = name => ui.nodes().some(n => n.props.className === name);
  assert.ok(visible('pe-tones') && !visible('pe-prompt'));
  ui.click('AI 对话');
  assert.ok(visible('pe-prompt') && !visible('pe-tones'));
  ui.click('修图记录');
  assert.ok(visible('pe-versions') && !visible('pe-prompt'));
  ui.click('手动调整');
  assert.equal(ui.session.photoTone.exposure, .25);
  assert.equal(editorTools({ sample: true }).find('去灰增透'), undefined);
  const offline = editorTools({ missing: true });
  offline.click('AI 对话');
  assert.ok(!offline.nodes().some(n => n.type === 'form'));
  offline.click('手动调整');
});

test('local tone boost explains a no-op and undo restores the previous undo point', () => {
  const ui = editorTools();
  ui.frame(null);
  assert.ok(ui.find('去灰增透').props.disabled);
  assert.equal(ui.find('去灰增透').props['aria-description'], '试调参数与当前相同');
  ui.frame(photoSettings({ exposure: .45 }));
  ui.click('去灰增透');
  assert.equal(ui.session.photoTone.exposure, .45);
  ui.frame(null);
  ui.click('撤销去灰增透');
  assert.equal(ui.session.photoTone.exposure, .25);
  assert.equal(ui.session.photoBefore.exposure, .1);
});

test('only history offers versions and previewing several versions keeps the original draft', () => {
  const messages = [1, 2].map(i => ({ id: String(i), request: 'edit', createdAt: String(i), engine: 'art',
    adjustments: photoSettings({ exposure: i }), before: photoSettings() }));
  const ui = editorTools({ saved: messages[1].adjustments, messages });
  ui.frame(null);
  assert.equal(ui.find('预览这版'), undefined);
  ui.click('修图记录 · 2');
  ui.click('预览这版');
  assert.equal(ui.session.photoTone.exposure, 1);
  ui.click('恢复已保存版');
  assert.equal(ui.session.photoTone.exposure, 2);
  assert.ok(ui.nodes().some(n => n.props.role === 'status' && n.children.includes('预览前有未保存调整')));
  ui.click('返回预览前');
  assert.equal(ui.session.photoTone.exposure, .25);
  assert.equal(ui.session.photoBefore.exposure, .1);
});

function fixture(rendering = { running: null }) {
  const refs = [], effects = [], timers = new Map(), paints = new Set();
  const reports = [], calls = [], started = [];
  let cursor = 0, elapsed = 0, pixel = 0;
  const ctx = {
    drawImage(img) { pixel = img.src; },
    getImageData() { return { data: Uint8ClampedArray.of(pixel, pixel, pixel, 255) }; },
    createImageData() { return { data: new Uint8ClampedArray(4) }; },
    putImageData(img) { pixel = img.data[0]; },
  };
  const canvas = { getContext: () => ctx };
  const frame = vm.runInNewContext(editor + '\nEditFrame', {
    ...preview, AbortController,
    Image: class { naturalWidth = 1400; naturalHeight = 700; async decode() {} },
    h(tag, { ref }) { ref.current = canvas; },
    useRef(value) { return refs[cursor++] ??= { current: value }; },
    useEffect(fn, deps) {
      const i = cursor++, prev = effects[i];
      if (prev && deps.every((d, j) => Object.is(d, prev.deps[j]))) return;
      prev?.dispose?.();
      effects[i] = { deps, dispose: fn() };
    },
    setTimeout(fn, delay) { timers.set(fn, elapsed + delay); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    requestAnimationFrame(fn) { paints.add(fn); return fn; },
    cancelAnimationFrame(fn) { paints.delete(fn); },
    callHost(args, signal) {
      const { promise, resolve } = Promise.withResolvers();
      calls.push({ args, signal, resolve: value => resolve({ dataUrl: value }) });
      return promise; // deliberately ignore cancellation, like a late transport
    },
  });
  return {
    canvas, calls, reports, started, pixel: () => pixel,
    show(tone, { hold = false, live = true, switching = false } = {}) {
      cursor = 0;
      frame({ base: { scanId: 'scan', assetId: 'asset' }, art: true, tone: photoSettings(tone),
        frameKey: JSON.stringify(photoSettings(tone)), hold, live, switching, rendering, report: r => reports.push(r),
        onRender: key => started.push(JSON.parse(key)) });
    },
    paint() { for (const fn of paints) fn(); paints.clear(); },
    tick(ms) {
      elapsed += ms;
      for (const [fn, due] of timers) if (due <= elapsed) { timers.delete(fn); void fn(); }
    },
    close() { effects.forEach(effect => effect.dispose?.()); },
  };
}

async function mounted() {
  const f = fixture();
  f.show({}, { live: false });
  f.tick(0);
  f.calls[0].resolve(105);
  await new Promise(setImmediate);
  assert.equal(f.pixel(), 105);
  return f;
}

test('remounting editors while a cancelled render finishes only starts the last visible photo', async () => {
  const slot = { running: null };
  const frames = Array.from({ length: 6 }, () => fixture(slot));
  for (const [i, frame] of frames.entries()) {
    frame.show({ warmth: i }, { live: false });
    frame.tick(0);
    if (i < 5) frame.close();
  }
  assert.deepEqual(frames.map(f => f.calls.length), [1, 0, 0, 0, 0, 0]);
  frames[0].calls[0].resolve(112);
  await new Promise(setImmediate);
  assert.deepEqual(frames.map(f => f.calls.length), [1, 0, 0, 0, 0, 1]);
  frames[5].calls[0].resolve(154);
  await new Promise(setImmediate);
  assert.equal(slot.running, null);
  assert.equal(frames[5].pixel(), 154);
  assert.equal(frames.slice(0, 5).flatMap(f => f.reports).length, 0);
  frames[5].close();
});

test('editor survives delayed process release but never retries non-busy errors or cancelled work', async () => {
  const slot = { running: null };
  let attempts = 0;
  const transient = Object.assign(new Error('still closing'), { code: 'RAW_BUSY' });
  const result = await preview.runPhotoRender(slot, new AbortController().signal, async () => {
    if (++attempts === 1) throw transient;
    return 'ready';
  });
  assert.equal(result, 'ready');
  assert.equal(attempts, 2);
  const stopped = new AbortController();
  const interrupted = preview.runPhotoRender(slot, stopped.signal, async () => { attempts++; throw transient; });
  await new Promise(setImmediate);
  stopped.abort();
  await assert.rejects(interrupted, { name: 'AbortError' });
  assert.equal(attempts, 3);
  const realError = Object.assign(new Error('photo changed'), { code: 'FILE_CHANGED' });
  await assert.rejects(preview.runPhotoRender(slot, new AbortController().signal, async () => {
    attempts++;
    throw realError;
  }), { code: 'FILE_CHANGED' });
  assert.equal(attempts, 4);
  assert.equal(slot.running, null);
});

test('short filmstrip hops launch no decoder and only the settled photo reaches the host', () => {
  const skipped = fixture();
  skipped.show({}, { live: false, switching: true });
  skipped.tick(preview.PHOTO_SWITCH_MS - 1);
  skipped.close();
  skipped.tick(1000);
  assert.equal(skipped.calls.length, 0);
  const current = fixture();
  current.show({}, { live: false, switching: true });
  current.tick(preview.PHOTO_SWITCH_MS);
  assert.equal(current.calls.length, 1);
  current.close();
  current.calls[0].resolve(141);
});

test('held inputs paint immediately, coalesce across sliders and issue one final ART request', async () => {
  const f = await mounted();
  f.show({ exposure: -1 }, { hold: true });
  f.paint();
  assert.ok(f.pixel() < 105);
  f.show({ exposure: .5 }, { hold: true });
  f.paint();
  assert.ok(f.pixel() > 105);
  assert.equal(f.canvas.width, preview.LIVE_EDGE);
  f.tick(5000);
  assert.equal(f.calls.length, 1);
  f.show({ exposure: .5 });
  f.tick(ART_SETTLE_MS - 1);
  f.show({ exposure: .5, contrast: 31 });
  f.tick(ART_SETTLE_MS - 1);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.started, [], 'do not flash the processing indicator between sliders');
  f.tick(1);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.started, [photoSettings({ exposure: .5, contrast: 31 })]);
  assert.deepEqual(f.calls[1].args.settings, photoSettings({ exposure: .5, contrast: 31 }));
  f.calls[1].resolve(146);
  await new Promise(setImmediate);
  assert.equal(f.pixel(), 146);
  assert.equal(f.canvas.width, 1400);
  f.show({ exposure: .5, contrast: 31 }, { live: false });
  f.show({ exposure: .4, contrast: 31 }, { hold: true });
  f.paint();
  assert.ok(f.pixel() < 146, 'dragging down starts at the exact ART exposure, not zero');
  f.close();
});

test('a superseded render cannot repaint the preview, even when the transport returns late', async () => {
  const f = await mounted();
  f.show({ exposure: 1 }); f.tick(ART_SETTLE_MS);
  f.show({ exposure: -.8 }, { hold: true }); f.paint();
  assert.equal(f.calls[1].signal.aborted, true);
  const live = f.pixel();
  f.calls[1].resolve(255);
  await new Promise(setImmediate);
  assert.equal(f.pixel(), live);
  f.show({ exposure: -.8 }); f.tick(ART_SETTLE_MS);
  f.calls[2].resolve(67);
  await new Promise(setImmediate);
  assert.equal(f.pixel(), 67);
  assert.equal(f.reports.length, 2);
  f.close();
});

test('returning to the exact frame, clicking without a change and leaving do not re-render', async () => {
  const f = await mounted();
  f.show({ exposure: 1 }, { hold: true }); f.paint();
  f.show({}, { live: false, hold: true }); f.paint();
  assert.equal(f.pixel(), 105);
  assert.equal(f.canvas.width, 1400);
  f.show({}, { live: false }); f.tick(1000);
  f.show({ contrast: 20 });
  f.close(); f.tick(1000); f.paint();
  assert.equal(f.calls.length, 1);
  assert.equal(f.pixel(), 105);
});
