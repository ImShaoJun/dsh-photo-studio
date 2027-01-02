import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import * as tasks from '../src/shared/tasks.js';
import { selectionIntent } from '../src/shared/selection-intent.js';
import { galleryRatio, pickerBlocks } from '../src/shared/gallery-rows.js';
import { photoSettings, hasCameraPreview, pairedRw2, usesArt } from '../src/shared/adjustments.js';

// Render the task UI with synthetic real-directory metadata and an offline RPC stub.
const assistantSource = await readFile(new URL('../src/client/assistant.js', import.meta.url), 'utf8');
const studio = await readFile(new URL('../src/client/studio.js', import.meta.url), 'utf8');
const gallery = await readFile(new URL('../src/client/gallery.js', import.meta.url), 'utf8');
const output = await readFile(new URL('../src/client/output.js', import.meta.url), 'utf8');
async function setup(initial, camera = false, settings = null, model = { mode: 'vision' }, local = {}) {
  const index = ['RAW', 'JPEG', 'Pair'].map((assetId, i) => ({
    assetId, name: assetId, pair: ['raw-only', 'jpeg-only', 'paired'][i], hasPreview: i > 0, files: [],
  }));
  if (camera) Object.assign(index[0], {
    previewSource: 'rw2-embedded', hasPreview: true, files: [{ kind: 'raw', name: 'P1.RW2' }],
  });
  if (typeof camera === 'string') Object.assign(index[0], {
    previewSource: 'jpeg', pair: 'paired', files: [{ kind: 'raw', name: 'P1.RW2' }, { kind: 'jpeg', name: 'P1.JPG' }],
  });
  const data = { lastTab: 'Poster', scanId: 'fixture', path: 'fixture', index };
  for (let i = 0; i < (local.extra ?? 0); i++) {
    index.push({ assetId: 'x' + i, name: 'x' + i, hasPreview: true, pair: 'jpeg-only', files: [] });
  }
  const records = ['Poster', 'Cover', 'Offline'].map((id, i) => ({
    id, name: id, revision: 1, count: 1, lockedIds: [], versions: [],
    assetIds: i === 2 ? ['RAW'] : ['RAW', 'JPEG', 'Pair'],
  }));
  const calls = [], states = [], effects = [];
  if (initial) Object.assign(records[0], initial);
  let cursor, desk;
  function useState(initial) {
    const i = cursor++;
    if (!(i in states)) states[i] = initial;
    return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
  }
  function h(type, attrs, ...children) {
    return { type, props: attrs ?? {}, children: children.flat(Infinity).filter(Boolean) };
  }
  const { usePhotoAssistant, useStudio } = vm.runInNewContext(assistantSource + '\n' + output + '\n' + gallery + '\n' + studio + '\n({usePhotoAssistant, useStudio})', {
    useMemo: fn => fn(), selectionIntent, galleryRatio, PhotoEditor: 'photo-editor',
    ...tasks, photoSettings, hasCameraPreview, pairedRw2, usesArt, AbortController, useState, useRef: current => useState({ current })[0], useEffect: fn => effects.push(fn),
    t: key => key === 'localeCode' ? 'zh' : key, h,
    button: (label, onClick, props) => h('button', { onClick, ...props }, label),
    row: (className, ...children) => h('div', { className }, ...children),
    async callHost(payload) {
      if (payload.method === 'modelStatus') return model;
      calls.push(payload);
      if (payload.method === 'listTasks') return { tasks: records, artVersion: camera ? '1.26.5' : null };
      if (payload.method === 'photoEditSource') return { camera: camera === 'paired' };
      if (payload.method === 'createTask') records.push({ ...payload, id: payload.name, revision: 1, lockedIds: [], versions: [] });
      return { task: records.find(task => task.id === (payload.taskId ?? payload.name)) };
    },
  });
  const byId = new Map(index.map(item => [item.assetId, item]));
  function render() {
    cursor = 0;
    effects.length = 0;
    const assistant = usePhotoAssistant(settings, null, data, local);
    return useStudio({ data, assistant, desk, setDesk: next => { desk = next; }, byId, root: {},
      filtered: index, selected: [], thumbnailView() {}, onSaved() {} }).render(() => null);
  }
  function nodes(el) { return el?.children ? [el, ...el.children.flatMap(nodes)] : []; }
  function find(fn) { return nodes(render()).find(fn); }
  const privacy = () => find(n => n.props.className === 'ps-privacy');
  const check = () => privacy().children[0].props;
  const click = name => {
    if (records.some(item => item.id === name)) return find(n => n.props['aria-label'] === '切换任务').props.onChange({ target: { value: name } });
    return find(n => n.type === 'button' && nodes(n).some(child => child.children.includes(name))).props.onClick();
  };
  render();
  effects.forEach(fn => fn());
  await new Promise(setImmediate);
  const notice = () => find(n => n.props.className === 'ps-notice').children[0];
  return { calls, click, privacy, check, find, notice, submit: () => find(n => n.type === 'form').props.onSubmit({ preventDefault() {} }) };
}

await test('semantic swap discloses a bounded shortlist and planner, opt-out and questions restrict the payload', async () => {
  const task = { currentId: 'v1', count: 2, goal: '沙滩', withImages: true, lockedIds: ['JPEG'],
    assetIds: ['JPEG', 'Pair', ...Array.from({ length: 60 }, (_, i) => 'x' + i)],
    versions: [{ id: 'v1', number: 1, source: 'user', items: [{ assetId: 'JPEG' }, { assetId: 'Pair' }] }] };
  for (const mode of ['swap', 'disabled', 'ask', 'noPlanner']) {
    const ui = await setup(task, false, null, { mode: 'vision', visualIndex: { model: 'v', entries: [] } },
      { ready: true, active: true, extra: 60 });
    ui.find(n => n.props['data-pick'] === 1).props.onClick();
    ui.click('继续讨论');
    const value = mode === 'ask' ? '为什么选第二张？' : '只换第二张，换成海边奔跑的孩子，有故事感';
    ui.find(n => n.type === 'input' && n.props.maxLength === 4000).props.onChange({ target: { value } });
    if (mode === 'disabled') ui.check().onChange({ target: { checked: false } });
    if (mode === 'noPlanner') {
      const checkbox = ui.find(n => n.type === 'label' && n.children.some(c => typeof c === 'string' && c.includes('让 AI 拆解')));
      checkbox.children[0].props.onChange({ target: { checked: false } });
    }
    if (mode === 'swap') assert.match(ui.notice(), /拆解要求另用 1 次纯文字调用.*26 张/);
    else assert.doesNotMatch(ui.notice(), /拆解要求/);
    ui.submit();
    await new Promise(setImmediate);
    const sent = ui.calls.at(-1);
    assert.equal(sent.method, 'suggestTask');
    if (['swap', 'noPlanner'].includes(mode)) {
      assert.equal(sent.localSearch.wait, true);
      assert.equal(sent.localSearch.plan, mode === 'swap');
      assert.equal(sent.localSearch.cap, 26);
      assert.equal(sent.visualPlan.uploadIds.length, 62);
      assert.equal(sent.slot, 1);
    } else {
      assert.equal(sent.localSearch, undefined);
      if (mode === 'ask') assert.deepEqual([...sent.visualPlan.uploadIds], ['JPEG', 'Pair']);
      else assert.equal(sent.withImages, false);
    }
  }
});

await test('single-photo AI sends only editing preferences and honors the chosen image source', async () => {
  const initial = { currentId: 'v1', withImages: true, photoEdits: { JPEG: {} },
    versions: [{ id: 'v1', number: 1, items: [{ assetId: 'JPEG' }] }] };
  const saved = { preference: '仅选片', editPreferences: { enabled: true, presets: ['camera'], note: '低饱和' } };
  const ui = await setup(initial, true, saved, { mode: 'vision', visualIndex: { model: 'm', entries: [['JPEG', {}]] } });
  ui.find(n => n.props['aria-label'] === '修第 1 张').props.onClick();
  const editor = () => ui.find(n => n.type === 'photo-editor').props;
  assert.equal(editor().input.source, 'description');
  const choose = source => editor().controls(false).children.at(-1).props.onChange({ target: { value: source } });
  assert.equal(ui.calls.length, 1);
  for (const key of ['description', 'original', 'text', 'render']) {
    choose(key);
    await editor().askPhoto('保留天空', 'natural');
    const call = ui.calls.at(-1);
    assert.equal(call.method, 'askPhoto');
    assert.equal(call.preference, '保留相机原有色彩风格 · 低饱和');
    assert.equal(call.reviewRender, key === 'render');
    assert.equal(call.withImages, key !== 'text');
    if (key === 'description') assert.equal(call.visualPlan.uploadIds.length, 0);
    else assert.equal(call.visualPlan, undefined);
  }
  await editor().planAction('planPhoto', '试调');
  assert.equal(ui.calls.at(-1).method, 'planPhoto');
  assert.equal(ui.calls.at(-1).preference, '保留相机原有色彩风格 · 低饱和');
  choose('text');
  const n = ui.calls.length;
  await editor().planAction('planPhoto', '不发送');
  assert.equal(ui.calls.length, n);
  saved.editPreferences.enabled = false;
  choose('description');
  await editor().askPhoto('再试', 'natural');
  assert.equal(ui.calls.at(-1).preference, undefined);
});

await test('an unavailable reference cannot silently become an original photo upload', async () => {
  const ui = await setup({ currentId: 'v1', withImages: false, versions: [{ id: 'v1', number: 1, items: [{ assetId: 'JPEG' }] }] });
  ui.find(n => n.props['aria-label'] === '修第 1 张').props.onClick();
  const editor = () => ui.find(n => n.type === 'photo-editor').props;
  assert.equal(editor().input.source, 'text');
  for (const editSource of ['description', 'render']) {
    editor().patch({ editSource });
    assert.equal(editor().input.source, 'text');
    await editor().askPhoto('询问', 'natural');
    assert.equal(ui.calls.at(-1).withImages, false);
  }
});

await test('confirmed picks lead to export and reopening the conversation sends nothing', async () => {
  const ui = await setup({ currentId: 'v1', confirmedId: 'v1',
    versions: [{ id: 'v1', number: 1, source: 'user', items: [{ assetId: 'JPEG' }] }] });
  assert.ok(ui.find(n => n.children.includes('已确认')));
  assert.ok(ui.find(n => n.children.includes('预览并导出')));
  assert.equal(ui.find(n => n.type === 'form'), undefined);
  ui.click('继续讨论');
  assert.ok(ui.find(n => n.type === 'form'));
  assert.deepEqual(ui.calls.map(call => call.method), ['listTasks']);
});

const reviewFixture = () => setup({ currentId: 'v1', count: 2,
  versions: [{ id: 'v1', number: 1, source: 'user',
    items: [{ assetId: 'JPEG', reason: 'First pick' }, { assetId: 'Pair', reason: 'Second pick' }] }] });

await test('continuous editing keeps prompts on their own photo and moves the selection without model calls', async () => {
  const ui = await reviewFixture();
  const editor = () => ui.find(n => n.type === 'photo-editor').props;
  ui.find(n => n.props['aria-label'] === '修第 1 张').props.onClick();
  editor().patch({ photoDraft: '第一张专用' });
  editor().sequence.copy({ exposure: .35 });
  await editor().sequence.move('Pair');
  assert.equal(editor().position, '第 2 张');
  assert.equal(editor().draft, '');
  assert.equal(editor().sequence.clipboard.values.exposure, .35);
  editor().patch({ photoDraft: '第二张专用' });
  await editor().sequence.move('JPEG');
  assert.equal(editor().draft, '第一张专用');
  await editor().sequence.move('Pair');
  assert.equal(editor().draft, '第二张专用');
  editor().back();
  assert.equal(ui.find(n => n.props['data-pick'] === 1).props['aria-pressed'], true);
  assert.deepEqual(ui.calls.map(c => c.method), ['listTasks']);
});

await test('returning to a draft cannot re-enable image sharing or reuse consent to send a new render', async () => {
  const ui = await setup({ currentId: 'v1', count: 2, withImages: true, versions: [
    { id: 'v1', number: 1, items: [{ assetId: 'JPEG' }, { assetId: 'Pair' }] },
  ] }, true);
  const editor = () => ui.find(n => n.type === 'photo-editor').props;
  ui.find(n => n.props['aria-label'] === '修第 1 张').props.onClick();
  assert.equal(editor().input.source, 'original');
  editor().patch({ photoDraft: '只用文字', editSource: 'text', photoStrength: 'strong' });
  await editor().sequence.move('Pair');
  assert.equal(editor().strength, 'natural');
  editor().patch({ editSource: 'render', photoDraft: '查看当前效果' });
  await editor().sequence.move('JPEG');
  assert.equal(editor().input.source, 'text');
  assert.equal(editor().strength, 'strong');
  await editor().askPhoto(editor().draft, editor().strength);
  assert.equal(ui.calls.at(-1).withImages, false);
  assert.equal(ui.calls.at(-1).reviewRender, false);
  assert.equal(ui.calls.at(-1).visualPlan, undefined);
  assert.equal(ui.calls.at(-1).strength, 'strong');
  await editor().sequence.move('Pair');
  assert.equal(editor().draft, '查看当前效果');
  assert.equal(editor().input.source, 'text');
});

await test('changing the viewing background preserves the selection and stays local across modes', async () => {
  const ui = await reviewFixture();
  const surface = () => ui.find(n => n.props.className === 'ps-shell').props['data-desk'];
  const control = label => ui.find(n => n.props['aria-label'] === label).props;
  assert.equal(surface(), 'dark');
  assert.ok(control('上一张').disabled);
  control('下一张').onClick();
  control('切换为浅色').onClick();
  ui.click('单张');
  assert.equal(surface(), 'light');
  assert.equal(ui.find(n => n.props['data-pick'] === 1).props['aria-pressed'], true);
  assert.ok(control('下一张').disabled);
  control('上一张').onClick();
  control('切换为深色').onClick();
  assert.equal(surface(), 'dark');
  assert.ok(control('上一张').disabled);
  assert.deepEqual(ui.calls.map(c => c.method), ['listTasks']);
});

await test('group review has one contextual action bar and the inspector preserves its selection', async () => {
  const ui = await reviewFixture();
  const tile = i => ui.find(n => n.props['data-pick'] === i);
  assert.equal(tile(0).props['aria-pressed'], true);
  assert.equal(ui.find(n => n.props.className === 'pr-reasons'), undefined);
  tile(1).props.onClick();
  assert.equal(tile(1).props['aria-pressed'], true);
  assert.equal(ui.find(n => n.props['aria-label'] === '换一张 · JPEG'), undefined);
  assert.ok(ui.find(n => n.props['aria-label'] === '换一张 · Pair'));
  ui.click('选片理由');
  assert.ok(ui.find(n => n.children.includes('Second pick')));
  ui.click('单张');
  assert.ok(ui.find(n => n.props.className === 'pr-enlarge'));
  ui.click('整组');
  assert.equal(tile(1).props['aria-pressed'], true);
  assert.deepEqual(ui.calls.map(c => c.method), ['listTasks']);
});

await test('questions and follow-ups never reselect and explicit ask-only mode persists', async () => {
  const ui = await reviewFixture();
  ui.click('继续讨论');
  for (const text of ['这张和刚才那张帆船，哪张更适合放在中间？', '那如果我发朋友圈呢？', '先不要换片', '我觉得这张有点亮']) {
    ui.find(n => n.type === 'input' && n.props.maxLength === 4000).props.onChange({ target: { value: text } });
    assert.equal(ui.find(n => n.props.className === 'ps-mode').props.value, 'ask');
    ui.submit();
    await new Promise(setImmediate);
    const call = ui.calls.at(-1);
    assert.equal(call.discuss, true);
    assert.equal(call.slot, undefined);
    assert.equal(call.count, undefined);
    assert.equal(call.previousSlot, undefined);
  }
  ui.find(n => n.props.className === 'ps-mode').props.onChange({ target: { value: 'ask' } });
  for (const text of ['这组照片怎么排', '换第二张']) {
    ui.find(n => n.type === 'input' && n.props.maxLength === 4000).props.onChange({ target: { value: text } });
    ui.submit();
    await new Promise(setImmediate);
    assert.equal(ui.calls.at(-1).discuss, true, 'explicit ask-only mode persists across turns');
  }
});

await test('relative requests follow the selected position while explicit positions take precedence', async () => {
  for (const [text, method, target] of [
    ['换一张更自然的', 'suggestTask', 1], ['换掉第一张', 'suggestTask', 0],
    ['第一张换成有帆船的，其他都保留。', 'suggestTask', 0], ['这张再换一张更简洁的', 'suggestTask', 1],
    ['这张怎么修？', 'askPhoto', 'Pair'], ['第一张怎么修？', 'askPhoto', 'JPEG'],
  ]) {
    const ui = await reviewFixture();
    ui.find(n => n.props['data-pick'] === 1).props.onClick();
    ui.click('继续讨论');
    ui.find(n => n.type === 'input' && n.props.maxLength === 4000).props.onChange({ target: { value: text } });
    assert.equal(ui.calls.length, 1);
    ui.submit();
    await new Promise(setImmediate);
    const call = ui.calls.at(-1);
    assert.equal(call.method, method);
    assert.equal(method === 'askPhoto' ? call.assetId : call.slot, target);
  }
});

await test('a replacement request cannot change the locked pick or start a model call', async () => {
  const ui = await setup({ currentId: 'v1', count: 2, lockedIds: ['JPEG'],
    versions: [{ id: 'v1', number: 1, source: 'user', items: [{ assetId: 'JPEG' }, { assetId: 'Pair' }] }] });
  ui.click('继续讨论');
  ui.find(n => n.type === 'input' && n.props.maxLength === 4000).props.onChange({ target: { value: '换一张' } });
  assert.equal(ui.find(n => n.props.type === 'submit').props.disabled, true);
  ui.submit();
  assert.equal(ui.calls.length, 1);
});

await test('large manual picks preserve order and scroll height across widths and incomplete rows', () => {
  const ids = Array.from({ length: 2000 }, (_, i) => 'photo-' + i);
  for (const [width, columns] of [[280, 2], [504, 3], [980, 5], [1024, 6]]) {
    const blocks = pickerBlocks(ids, width);
    assert.deepEqual(blocks.flatMap(block => block.rows.flat()), ids);
    assert.ok(blocks.every(block => block.columns === columns && block.rows.length <= 3));
    const height = blocks.reduce((sum, block) => sum + block.height + 15, 0) - 15;
    const expected = Math.ceil(ids.length / columns) * ((width + 15) / columns + 29) - 15;
    assert.ok(Math.abs(height - expected) < .01);
  }
});

await test('manual arrows move photos around locked positions and leave fixed picks untouched', async () => {
  const ui = await setup({ currentId: 'v1', count: 3, lockedIds: ['Pair'],
    versions: [{ id: 'v1', number: 1, source: 'user', items: ['RAW', 'Pair', 'JPEG'].map(assetId => ({ assetId })) }] });
  ui.click('编辑选片');
  ui.find(n => n.props['aria-label'] === '前移第 3 张').props.onClick();
  ui.click('保存这一版');
  assert.deepEqual([...ui.calls.at(-1).assetIds], ['JPEG', 'Pair', 'RAW']);
});

await test('real tasks default to eligible thumbnails only, remember opt-out per task, and require explicit submission', async () => {
  const ui = await setup();
  assert.equal(ui.check().checked, true);
  assert.match(ui.notice(), /AI.*2 张缩略图/);
  ui.check().onChange({ target: { checked: false } });
  ui.click('Cover');
  assert.equal(ui.check().checked, true);
  assert.deepEqual(ui.calls.map(c => c.method), ['listTasks']);
  ui.submit();
  ui.click('Poster');
  assert.equal(ui.check().checked, false);
  ui.submit();
  ui.click('Offline');
  assert.equal(ui.check().checked, false);
  assert.equal(ui.check().disabled, true);
  ui.submit();
  assert.deepEqual(ui.calls.slice(1).map(c => [c.taskId, c.withImages]), [['Cover', true], ['Poster', false], ['Offline', false]]);
});

await test('a new embedded RW2 uses the camera match while an existing edit keeps its original engine', async () => {
  for (const saved of [false, 'conversation', true]) {
    const ui = await setup({ currentId: 'v1', versions: [{ id: 'v1', source: 'user', number: 1, items: [{ assetId: 'RAW' }] }],
      photoEdits: saved === 'conversation' ? { RAW: { messages: [{ engine: 'art' }] } } :
        saved ? { RAW: { savedEngine: 'art', saved: { exposure: 0.3 } } } : undefined }, true);
    ui.click('继续讨论');
    const input = ui.find(n => n.type === 'input' && n.props.maxLength === 4000);
    input.props.onChange({ target: { value: '第一张怎么修' } });
    ui.submit();
    await new Promise(setImmediate);
    const request = ui.calls.at(-1);
    assert.equal(request.engine, saved === true ? 'art' : 'art-camera');
    assert.equal(request.settings.exposure, saved === true ? 0.3 : 0);
    assert.equal(request.reviewRender, false);
  }
});

await test('a paired JPEG does not prevent the verified RW2 camera default; missing embedded data falls back', async () => {
  for (const kind of ['paired', 'unavailable']) {
    const ui = await setup({ currentId: 'v1', versions: [{ id: 'v1', source: 'user', number: 1, items: [{ assetId: 'RAW' }] }] }, kind);
    assert.deepEqual(ui.calls.map(c => c.method), ['listTasks']);
    ui.click('继续讨论');
    const input = ui.find(n => n.type === 'input' && n.props.maxLength === 4000);
    input.props.onChange({ target: { value: '第一张怎么修' } });
    ui.submit();
    await new Promise(setImmediate);
    assert.deepEqual(ui.calls.map(c => c.method), ['listTasks', 'photoEditSource', 'askPhoto']);
    assert.equal(ui.calls[1].assetId, 'RAW');
    assert.equal(ui.calls[2].engine, kind === 'paired' ? 'art-camera' : 'art');
  }
});

await test('the locked third photo gets its own request and a single-photo disclosure, never a new selection', async () => {
  const ui = await setup({
    count: 3, currentId: 'v1', lockedIds: ['RAW', 'Pair', 'JPEG'], withImages: true,
    versions: [{ id: 'v1', source: 'user', number: 1, items: ['RAW', 'Pair', 'JPEG'].map(assetId => ({ assetId })) }],
  });
  ui.click('继续讨论');
  const input = ui.find(n => n.type === 'input' && n.props.maxLength === 4000);
  input.props.onChange({ target: { value: '第三张该如何修' } });
  assert.match(ui.notice(), /1 张缩略图/);
  assert.equal(ui.find(n => n.props.type === 'submit').props.disabled, false);
  assert.equal(ui.calls.length, 1);
  ui.submit();
  await new Promise(setImmediate);
  assert.deepEqual(ui.calls.map(call => call.method), ['listTasks', 'askPhoto']);
  const call = ui.calls[1];
  assert.equal(call.assetId, 'JPEG');
  assert.equal(call.versionId, 'v1');
  assert.equal(call.taskId, 'Poster');
  assert.equal(call.withImages, true);
  assert.equal(call.request, '第三张该如何修');
  assert.equal('assetIds' in call, false);
});

await test('a typed question or a shorter edit discloses and requests only current picks, even after a manual version', async () => {
  for (const [request, mode, size] of [['为什么选第一张？', 'ask', undefined], ['精简到 1 张', 'current', 1]]) {
    const ui = await setup({
      count: 2, currentId: 'v1', withImages: false,
      versions: [{ id: 'v1', source: 'user', number: 1, items: [{ assetId: 'JPEG' }, { assetId: 'RAW' }] }],
    });
    ui.click('继续讨论');
    assert.equal(ui.check().checked, false);
    assert.match(ui.notice(), /不发送图片或画面描述/);
    ui.check().onChange({ target: { checked: true } });
    assert.match(ui.notice(), /1 张缩略图/, 'opening discussion only considers the current version');
    ui.find(n => n.type === 'input' && n.props.maxLength === 4000).props.onChange({ target: { value: request } });
    assert.equal(ui.find(n => n.props.className === 'ps-mode').props.value, mode);
    assert.match(ui.notice(), /1 张缩略图/);
    ui.check().onChange({ target: { checked: false } });
    assert.equal(ui.calls.length, 1);
    ui.submit();
    const call = ui.calls.at(-1);
    assert.equal(call.method, 'suggestTask');
    assert.equal(call.request, request);
    assert.equal(call.count, size);
    assert.equal(!!call.discuss, mode === 'ask');
    assert.equal(!!call.fromCurrent, mode === 'current');
    assert.equal(call.withImages, false);
  }
});
