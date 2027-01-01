import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { resolvePhotoFolder } from '../src/client/folder-picker.js';

test('picker accepts Explorer paths and names below Pictures, never a root, alias or traversal', () => {
  const location = { path: 'D:\\Pictures\\旅途\\Day 1', name: 'Day 1' };
  for (const value of ['"D:\\Pictures\\旅途\\Day 1"', ' d:/pictures/旅途/Day 1/ ', '旅途\\Day 1']) {
    assert.deepEqual(resolvePhotoFolder(value), location);
  }
  assert.ok(resolvePhotoFolder('旅途', false).issue, 'native results must be absolute');
  for (const value of ['D:\\Pictures', 'D:/Pictures-other/day', 'C:/Pictures/1', 'E:/RAW']) assert.ok(resolvePhotoFolder(value).path);
  for (const value of ['', 'C:/', 'D:Pictures\\sub',
    '\\\\host\\share', '\\\\?\\D:\\Pictures\\x', '../outside', 'folder/./sibling', 'D:/Pictures/../x',
    '子目录\\..\\foo', 'name:stream', 'CON', 'Nul.jpg', 'album.', 'foo*/bar', 'a'.repeat(1025)]) {
    assert.ok(resolvePhotoFolder(value).issue, value);
  }
});

// Exercise the packaged main slot with a simulated owner, without mounting the album or touching disk photos.
test('Finder paths keep case, spaces and Unicode; relative names need the host Pictures root', () => {
  const root = '/Users/demo/Pictures';
  const album = { path: root + '/海岸 两日', name: '海岸 两日' };
  for (const name of ['海岸 两日', '~/Pictures/海岸 两日/', '"/Users/demo/Pictures/海岸 两日"']) {
    assert.deepEqual(resolvePhotoFolder(name, true, root), album);
  }
  assert.equal(resolvePhotoFolder('/Volumes/SD Card/DCIM/104_PANA', false, root).name, '104_PANA');
  assert.equal(resolvePhotoFolder('/Users/demo/Coast ', false, root).name, 'Coast ');
  for (const name of ['/', '//host/share', 'C:\\Photos', '/Users/../private', '~/../test', '.', 'a/..', '/Users/a\0b']) {
    assert.ok(resolvePhotoFolder(name, true, root).issue, name);
  }
  assert.ok(resolvePhotoFolder('海岸 两日', false, root).issue);
});

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
function picker(locale = 'zh', primitives) {
  let render, language, cursor, sidebar;
  let mounting = true;
  const states = [], requests = [], cleanups = [];
  const host = {
    pickDirectory: async () => null,
    status: async () => ({ ok: true, value: { scanId: null } }),
    scan: async ({ path }) => {
      host.recent = [{ path, name: path.split('\\').pop(), count: 1 }, ...(host.recent ?? [])];
      return { ok: true, value: Object.freeze({ scanId: String(requests.length), path,
        index: [{ pair: 'raw-only', files: [{ id: 'one', name: 'A.RW2' }] },
          { pair: 'related', files: [{ id: 'side', name: 'A.XMP' }] }], relations: [{ fileId: 'side' }] }) };
    },
  };
  function useState(initial) {
    const i = cursor++;
    if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial;
    return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
  }
  const react = {
    useState, useRef: current => useState({ current })[0], useSyncExternalStore() {},
    useEffect(effect, deps) {
      if (mounting && !deps.length) cleanups.push(effect());
    },
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
  };
  const ctx = {
    locale: { register(id, table) { language = table[locale]; }, bind: () => key => language[key] },
    effect: callback => callback(),
    slots: { inject: (name, fn) => fn(), register(options, component) {
      if (options.name === 'sidebar.panellist') sidebar = options;
      if (options.name === 'main') render = component;
    } },
    get: key => key === 'uiWorkspace' ? host : { rpc: { call: (channel, endpoint, args, signal) => {
      assert.equal(channel, '/photograph');
      assert.equal(endpoint, 'photograph.dispatch');
      if (args.method === 'librarySettings') return Promise.resolve({ ok: true, value: { picturesRoot: host.picturesRoot, recent: host.recent ?? [], projects: args.overview && host.projects, cache: true, available: true } });
      requests.push({ ...args, signal });
      return host[args.method](args);
    } } },
  };
  const window = { __ModuleLoader__: { load: def => def.factory(id => {
    if (id === 'react') return react;
    assert.equal(id, '@deepseek-ai/dsh-client-ui-primitives');
    if (!primitives) throw new Error('Legacy host');
    return primitives;
  }).apply(ctx) } };
  vm.runInNewContext(source, { window, AbortController, AbortSignal });
  function nodes() {
    cursor = 0;
    const walk = node => node?.children ? [node, ...node.children.flatMap(walk)] : [];
    const tree = walk(render());
    mounting = false;
    return tree;
  }
  const find = predicate => nodes().find(predicate);
  const byClass = name => find(n => n.props.className === name);
  const click = node => node.props.onClick({ currentTarget: {} });
  return {
    host, requests, byClass, click, sidebar, find,
    async remount() {
      for (const cleanup of cleanups.splice(0)) cleanup?.();
      states.length = 0;
      mounting = true;
      nodes();
      await new Promise(resolve => setImmediate(resolve));
    },
    action: label => click(find(n => n.type === 'button' && n.children.includes(label))),
    browse: () => click(byClass('pf-switch').children[0]),
    quick: () => click(byClass('pf-switch').children[1]),
    type: value => find(n => n.type === 'input').props.onChange({ target: { value } }),
    submit: () => find(n => n.type === 'form').props.onSubmit({ preventDefault() {} }),
    cancel: () => click(find(n => n.type === 'button' && n.children.includes('取消'))),
    album: () => find(n => n.props.data)?.props.data,
    recent: () => nodes().filter(n => n.type === 'button' && n.children[0]?.props?.className === 'pf-item'),
  };
}

test('the first page is available while the next page is pending and browsing survives completion', async () => {
  const ui = picker();
  const row = assetId => ({ assetId, name: assetId, pair: 'jpeg-only', hasPreview: true, files: [{ name: assetId }] });
  ui.host.pickDirectory = async () => 'D:\\Pictures\\Coast';
  ui.host.scan = async () => ({ ok: true, value: { scanId: 'stream', index: [row('a')], relations: [], totalPhotos: 2, nextOffset: 1 } });
  let resume;
  ui.host.scanNext = ({ scanId, offset }) => {
    assert.equal(scanId, 'stream');
    assert.equal(offset, 1);
    return new Promise(resolve => { resume = resolve; });
  };
  await ui.browse();
  const loading = ui.submit();
  await new Promise(setImmediate);
  const preview = () => ui.find(n => n.props?.stream)?.props;
  const first = preview();
  assert.equal(first.count, 1);
  assert.equal(first.total, 2);
  const sequence = first.stream.ids;
  const record = first.stream.thumbnails.get('a');
  first.stream.exploring = true;
  resume({ ok: true, value: { scanId: 'stream', path: 'D:\\Pictures\\Coast', index: [row('b')], relations: [], nextOffset: null } });
  await loading;
  assert.equal(preview().ready, true);
  assert.equal(preview().stream.thumbnails.get('a'), record);
  assert.deepEqual([...sequence], ['a', 'b']);
  preview().exit();
  assert.deepEqual(Array.from(ui.album().index, item => item.assetId), ['a', 'b']);
});

test('the sidebar, page and installed plugin share a localized title and stable registration ID', async () => {
  for (const [locale, expected] of [['zh', '照片工作台'], ['en', 'Photo studio']]) {
    const ui = picker(locale);
    const meta = JSON.parse(await readFile(new URL('../locale/' + locale + '.json', import.meta.url), 'utf8')).meta;
    assert.equal(meta.title, expected);
    assert.equal(ui.sidebar.id, 'dsh-plugin-photograph');
    assert.equal(ui.sidebar.label(), expected);
    assert.equal(ui.byClass('phg-brand').children[0], expected);
    assert.equal(ui.byClass('pf-switch').children[1].props['aria-label'], locale === 'zh' ? '粘贴路径' : 'Paste path');
  }
});

test('the studio starts without an album or host call and the sample is opt-in and reversible', async () => {
  const ui = picker();
  assert.ok(ui.byClass('pf-start'));
  assert.equal(ui.album(), undefined);
  assert.equal(ui.byClass('pf-switch').children[1].props['aria-label'], '粘贴路径');
  await ui.browse();
  ui.quick();
  ui.cancel();
  assert.ok(ui.byClass('pf-start'));
  ui.click(ui.byClass('pf-demo'));
  assert.equal(ui.album().scanId, 'sample');
  ui.action('返回开始页');
  assert.ok(ui.byClass('pf-start'));
  ui.click(ui.byClass('pf-demo'));
  await ui.remount();
  assert.equal(ui.album(), undefined);
  assert.deepEqual(ui.requests, []);
});

test('sample returns to the authorized folder and a stale session falls back to start without rescanning', async () => {
  const ui = picker();
  ui.quick();
  ui.type('first');
  await ui.submit();
  const album = ui.album();
  ui.action('示例图库');
  assert.equal(ui.album().scanId, 'sample');
  ui.action('返回当前目录');
  assert.equal(ui.album(), album);
  ui.host.status = async () => ({ ok: true, value: { scanId: album.scanId } });
  await ui.remount();
  assert.equal(ui.album(), album);
  ui.host.status = async () => ({ ok: true, value: { scanId: null } });
  await ui.remount();
  assert.equal(ui.album(), undefined);
  assert.ok(ui.byClass('pf-start'));
  assert.equal(ui.byClass('pf-switch').children[1].props['aria-label'], '最近目录或粘贴路径');
  ui.quick();
  ui.click(ui.recent()[0]);
  assert.ok(ui.byClass('pf-review'));
  assert.deepEqual(ui.requests.map(r => r.method), ['scan', 'status', 'status']);
});

test('Finder and the DSH picker share the owner confirmation boundary', async () => {
  const ui = picker();
  ui.host.picturesRoot = '/Users/test/Pictures';
  await ui.remount();
  ui.quick();
  ui.type('Day 1');
  await ui.submit();
  assert.equal(ui.requests[0].path, '/Users/test/Pictures/Day 1');
  ui.host.pickDirectory = async () => '/Volumes/外接硬盘/Day 2';
  await ui.browse();
  assert.equal(ui.requests.length, 1);
  await ui.submit();
  assert.equal(ui.requests[1].path, '/Volumes/外接硬盘/Day 2');
});

test('DSH controls keep slot buttons, modal refs and switch labels; photo covers stay native', async () => {
  const kit = { Button: { render() {} }, Input: { render() {} }, Switch: {}, Modal: {} };
  const ui = picker('zh', kit);
  assert.equal(ui.byClass('pf-switch').children[0].type, kit.Button);
  assert.equal(ui.byClass('pf-demo').type, 'button');
  await ui.remount();
  ui.quick();
  assert.equal(ui.find(node => node.type === kit.Modal).props.open, true);
  assert.ok(ui.find(node => node.type === kit.Input).props.ref);
  assert.equal(ui.find(node => node.props.type === 'submit').props.variant, 'primary');
  assert.ok(ui.find(n => n.type === 'label' && n.children[0]?.type === kit.Switch));
  assert.ok(ui.byClass('pf-scroll'));
});

test('native choice, cancellation and recent folders do not grant access until explicit confirmation', async () => {
  const ui = picker();
  await ui.browse();
  assert.equal(ui.byClass('pf-panel'), undefined);
  ui.host.pickDirectory = async () => 'D:\\Pictures\\海边';
  await ui.browse();
  assert.ok(ui.byClass('pf-review'));
  assert.equal(ui.requests.length, 0);
  ui.cancel();
  ui.quick();
  assert.equal(ui.recent().length, 0);
  ui.type('"D:\\Pictures\\海边"');
  await ui.submit();
  const { signal, ...payload } = ui.requests[0];
  assert.deepEqual(payload, { method: 'scan', confirmed: true, requirePhotos: true, view: 'workbench', batched: true, path: 'D:\\Pictures\\海边' });
  assert.equal(ui.album().path, payload.path);
  assert.deepEqual(Array.from(ui.album().catalog.files, file => file.name), ['A.RW2', 'A.XMP']);
  assert.equal(ui.album().catalog.relations[0].fileId, 'side');
  ui.quick();
  ui.click(ui.recent()[0]);
  assert.ok(ui.byClass('pf-review'));
  assert.equal(ui.requests.length, 1);
  await ui.submit();
  ui.quick();
  assert.equal(ui.recent().length, 1);
});

test('only the five most recently opened folders are offered, unique by Windows path and local to this client', async () => {
  const ui = picker();
  for (const name of ['a', 'b', 'c', 'd', 'e', 'f', 'C']) {
    ui.quick();
    ui.type(name);
    await ui.submit();
  }
  ui.quick();
  assert.deepEqual(ui.recent().map(node => node.props.title.split('\\').pop()), ['C', 'f', 'e', 'd', 'b']);
  const other = picker();
  other.quick();
  assert.equal(other.recent().length, 0);
});

test('first visit offers one folder action and a sample without empty history or implicit authorization', async () => {
  const ui = picker();
  await ui.remount();
  assert.ok(ui.byClass('pw-welcome'));
  assert.ok(ui.byClass('pf-switch'));
  assert.ok(ui.byClass('pf-demo'));
  assert.equal(ui.byClass('pw-jobs'), undefined);
  assert.equal(ui.requests.length, 0);
});

test('workspace lists recent tasks without scanning and resumes the chosen task only after approval', async () => {
  const ui = picker();
  ui.host.recent = [{ path: 'D:\\Pictures\\Coast', name: 'Coast', count: 18 }];
  ui.host.projects = [
    { id: 'cover', name: 'Cover', folder: 0, edit: true, picks: 2, version: 3 },
    { id: 'story', name: 'Story', folder: 0, edit: false, picks: 4, version: 2 },
  ];
  await ui.remount();
  assert.ok(ui.byClass('pw-dashboard'));
  assert.equal(ui.requests.length, 0);
  ui.click(ui.byClass('pw-task'));
  assert.ok(ui.byClass('pf-review'));
  assert.equal(ui.requests.length, 0);
  ui.cancel();
  assert.equal(ui.requests.length, 0);
  ui.click(ui.byClass('pw-task'));
  await ui.submit();
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.requests[0].path, 'D:\\Pictures\\Coast');
  assert.equal(ui.album().lastTab, 'cover');
  assert.equal(ui.album().resumeEdit, true);
  assert.equal(ui.album().resumeProject, true);
  ui.action('工作台首页');
  await new Promise(setImmediate);
  assert.equal(ui.album(), undefined);
  ui.click(ui.byClass('pw-folder'));
  assert.equal(ui.album().lastTab, 'home');
  assert.equal(ui.album().resumeProject, false);
  assert.equal(ui.requests.length, 1, 'same authorized folder needs no additional scan');
});

test('the picker explains how to restart a previous host with no dedicated photo channel', async () => {
  const ui = picker();
  ui.host.scan = async () => { throw new Error('transport failure for /photograph/photograph.dispatch: HTTP 404'); };
  ui.quick();
  ui.type('D:\\模拟相册\\调整后');
  await ui.submit();
  assert.match(ui.byClass('phg-error').children[0], /应用 → 退出/);
  assert.equal(ui.album(), undefined);
  assert.equal(ui.requests.length, 1);
});

test('unavailable picker falls back to typing, invalid paths never scan and failed or cancelled scans retain the previous album', async () => {
  const ui = picker();
  ui.host.pickDirectory = async () => { throw new Error('offline'); };
  await ui.browse();
  assert.ok(ui.byClass('pf-edit'));
  ui.type('D:\\Other\\..\\outside');
  await ui.submit();
  assert.equal(ui.requests.length, 0);
  ui.type('first');
  await ui.submit();
  const previous = ui.album();
  ui.quick();
  ui.type('empty');
  ui.host.scan = async () => ({ ok: false, error: { code: 'EMPTY_DIRECTORY' } });
  await ui.submit();
  assert.match(ui.byClass('phg-error').children[0], /子目录/);
  assert.equal(ui.album(), previous);
  let finish;
  ui.host.scan = () => new Promise(resolve => { finish = resolve; });
  ui.type('second');
  const scanning = ui.submit();
  await ui.submit();
  assert.equal(ui.requests.length, 3, 'double submission should be ignored');
  ui.cancel();
  assert.equal(ui.requests.at(-1).signal.aborted, true);
  finish({ ok: true, value: { path: 'D:\\Pictures\\second', index: [] } });
  await scanning;
  assert.equal(ui.album(), previous);
  ui.quick();
  assert.deepEqual(ui.recent().map(item => item.props.title), [previous.path]);
});
