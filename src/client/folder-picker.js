// Embedded in the DSH client. A path suggestion carries no scan ID, file list or permission.
let recentPhotoFolders = [];
const folderKey = path => path?.startsWith('/') ? path : path?.toLowerCase();

export function resolvePhotoFolder(value, allowName = true, picturesRoot) {
  let text = allowName ? value.trim() : value;
  // Windows Explorer's "Copy as path" includes quotes.
  if (text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1);
  if (!text || /[\u0000-\u001f]/.test(text)) return { issue: 'invalidPath' };
  if (picturesRoot?.startsWith('/') || (!picturesRoot && text.startsWith('/'))) {
    if (text.startsWith('//') || /^[a-z]:[\\/]|^\\/i.test(text)) return { issue: 'invalidPath' };
    if (allowName && picturesRoot && text.startsWith('~/')) text = picturesRoot.slice(0, picturesRoot.lastIndexOf('/')) + text.slice(1);
    if (!text.startsWith('/')) {
      if (!allowName || !picturesRoot || text.startsWith('~')) return { issue: 'invalidPath' };
      text = picturesRoot + '/' + text;
    }
    const parts = text.split('/').filter(Boolean);
    if (!parts.length || text.length > 1024 || parts.some(name => name === '.' || name === '..')) return { issue: 'invalidPath' };
    return { path: '/' + parts.join('/'), name: parts.at(-1) };
  }
  text = text.replaceAll('/', '\\').replace(/\\+$/, '');
  if (!text) return { issue: 'invalidPath' };
  if (!/^(?:[a-z]:|\\)/i.test(text) && allowName) text = (picturesRoot || 'D:\\Pictures') + '\\' + text;
  const [drive, ...parts] = text.split('\\');
  if (!/^[a-z]:$/i.test(drive) || !parts.length) return { issue: 'invalidPath' };
  if (drive.toLowerCase() === 'd:' && parts[0].toLowerCase() === 'pictures') parts[0] = 'Pictures';
  if (text.length > 1024 || parts.some(part => !part || /[\u0000-\u001f<>:"|?*]|[. ]$/.test(part) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) return { issue: 'folderNameError' };
  return { path: [drive.toUpperCase(), ...parts].join('\\'), name: parts.at(-1) };
}

function folderIcon(type, size = 17) {
  const lines = {
    folder: 'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18',
    paste: 'M9 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3M9 3h6v4H9zM8 12h8m-8 4h5',
    down: 'M6 9l6 6 6-6', close: 'M6 6l12 12M18 6 6 18',
    picks: 'M4 4h16v16H4zM8 12l3 3 6-6',
    tune: 'M3 7h5m4 0h9M3 17h10m4 0h4M8 4v6h4V4zM13 14v6h4v-6z',
    export: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
    next: 'M9 5l7 7-7 7', shield: 'M12 3 4 6v5c0 5 3 8 8 10 5-2 8-5 8-10V6zM8.5 11.5 11 14l4.5-5',
  };
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    strokeLinecap: 'round', strokeLinejoin: 'round', strokeWidth: 1.7, 'aria-hidden': true }, h('path', { d: lines[type] }));
}

function folderStart(folders, openSample, settings, update, problem) {
  const say = (zh, en) => t('localeCode') === 'zh' ? zh : en;
  const recent = settings?.recent ?? recentPhotoFolders;
  const projects = (settings?.projects ?? []).filter(project => recent[project.folder]);
  const shots = n => say(n + ' 张', n + (n === 1 ? ' photo' : ' photos'));
  const date = value => {
    const dt = new Date(value);
    return Number.isNaN(dt.getTime()) ? '' : dt.toLocaleDateString(t('localeCode') === 'zh' ? 'zh-CN' : 'en', {
      year: 'numeric', month: 'short', day: 'numeric',
    });
  };
  const open = (folder, project) => event => folders.resume(event, folder, project);
  const projectRow = project => {
    const folder = recent[project.folder];
    const stage = project.edit ? say('修图中', 'Editing') : project.confirmed ? say('已确认', 'Confirmed') :
      project.version ? say('试选中', 'Draft') : say('未选片', 'New');
    const resume = project.edit ? say('继续修图', 'Resume editing') : project.confirmed ?
      project.rawOnly ? say('取 RAW 清单', 'RAW files') : say('预览并导出', 'Preview and export') :
      project.version ? say('检查这组照片', 'Review picks') : say('开始选片', 'Pick photos');
    const details = [folder.name, project.version && say('第 ' + project.version + ' 版', 'V' + project.version),
      project.exportVersion && say('第 ' + project.exportVersion + ' 版可导出', 'V' + project.exportVersion + ' available to export'),
      project.picks && shots(project.picks), project.confirmed && project.edit && say('已确认选片', 'Picks confirmed'),
      project.saved && say('已保存调整', 'Saved edit')].filter(Boolean);
    return button(h('span', { className: 'pw-task-content' },
      h('span', { className: 'pw-stage', 'data-active': !project.confirmed || project.edit }, stage),
      h('span', { className: 'pw-stack' }, h('strong', null, project.name),
        h('small', null, details.join(' · '))),
      h('small', { className: 'pw-when' }, date(project.updated)),
      h('span', { className: 'pw-resume' }, resume, folderIcon('next', 15))),
      open(folder, project), { className: 'pw-task', key: project.id, title: folder.path, disabled: folders.locked });
  };
  const demo = button(h('span', { className: 'pw-sample' },
    h('span', { className: 'pw-photos', 'aria-hidden': true }, [2, 1, 3].map(i =>
      h('span', { key: i }, h('span', { className: 'phg-sample', style: {
        backgroundPosition: ((i % 3) * 50) + '% ' + (i < 3 ? 0 : 100) + '%' } })))),
    h('span', { className: 'pw-caption' }, h('strong', null, t('demo') + ' · ' + say('海岸两日', 'Coast in two days')),
      h('span', null, say('打开样片', 'Open sample'), folderIcon('next')))), openSample, { className: 'pf-demo', disabled: folders.locked });
  const error = problem && row('ps-feedback', h('span', { role: 'alert' }, problem),
    button(t('retry'), () => update().catch(() => {}), { className: 'ps-link' }));
  if (!recent.length) {
    const step = (icon, title, detail) => h('li', { key: icon }, folderIcon(icon, 21),
      h('div', null, h('h2', null, title), h('p', null, detail)));
    return h('section', { className: 'pf-start', 'aria-labelledby': 'pf-heading' },
      h('div', { className: 'pw-dashboard pw-first' },
        h('div', { className: 'pw-welcome' },
          h('div', { className: 'pw-intro' },
            h('h1', { id: 'pf-heading' }, say('打开本地照片', 'Open local photos')),
            h('p', null, say('从一批照片里选出几组作品，也可以单独修一张。',
              'Create several selections from one shoot or edit a single photo.')),
            folders.trigger,
            h('small', { className: 'pw-safe' }, folderIcon('shield', 15),
              say('打开目录只在本机扫描，原片保持不变。', 'Opening a folder scans locally. Originals stay untouched.'))),
          demo),
        error,
        h('ol', { className: 'pw-steps' },
          step('picks', say('选片', 'Select'), say('自己挑选，或让 AI 初选', 'Pick manually or start with AI')),
          step('tune', say('调整', 'Refine'), say('换片、排序、修图', 'Swap, reorder and edit')),
          step('export', say('导出', 'Export'), say('JPEG 成片或 RAW 清单', 'JPEG copies or RAW list')))));
  }
  return h('section', { className: 'pf-start', 'aria-labelledby': 'pf-heading' },
    h('div', { className: 'pw-dashboard' },
      row('phg-between pw-lead',
        h('h1', { id: 'pf-heading' }, say('工作台', 'Workspace')),
        folders.trigger),
      error,
      h('div', { className: 'pw-grid' },
        h('section', { className: 'pw-jobs' },
          h('h2', null, say('最近任务', 'Recent projects')),
          projects.length ? h('div', { className: 'pw-list' }, projects.map(projectRow)) :
            h('div', { className: 'pw-empty' },
              h('strong', null, say('打开最近目录，开始新任务', 'Reopen a folder to start a project')),
              h('p', null, say('例如，从一次旅行里挑 6 张照片讲故事，再选 1 张做封面。', 'Try choosing six photos for a travel story and one for the cover.')),
              h('small', null, say('也可以自己选片。任务会自动保存在本机。', 'Or pick manually. Projects are saved locally.')))),
        h('aside', { className: 'pw-folders' },
          row('phg-between', h('h2', null, say('最近目录', 'Recent folders')),
            recent.length > 0 && button(say('清空最近列表', 'Clear recents'), () => update({ forget: true }).catch(() => {}),
              { className: 'ps-link', disabled: folders.locked,
                title: say('只清空首页和目录历史，保留任务与原片', 'Hide recent folders and projects without deleting work') })),
          recent.map(folder => button(
            h('span', { className: 'pw-folder-line' }, folderIcon('folder', 20),
              h('span', { className: 'pw-stack' }, h('strong', null, folder.name), h('small', null, folder.path)),
              h('small', null, shots(folder.count))),
            open(folder), { className: 'pw-folder', title: folder.path, key: folder.path, disabled: folders.locked })),
          demo)),
      h('p', { className: 'pw-safety' }, folderIcon('shield', 15), say(
        '首页只显示本机记录。重启后确认目录授权，才会读取照片。', 'This page uses local history. After a restart, confirm access before loading photos.'))));
}

function useFolderPicker(setData, start, settings, update, tone) {
  const [panel, setPanel] = useState(null);
  const [busy, setBusy] = useState('');
  const [loaded, setLoaded] = useState(null);
  const pending = useRef(null), opener = useRef(null), dialogRef = useRef(null);
  const field = useRef(null), submit = useRef(null), cancel = useRef(null);
  const picking = busy === 'picking', scanning = busy === 'indexing';
  const quick = panel?.mode === 'quick';
  const root = settings?.picturesRoot;
  const posix = root?.startsWith('/') || (!root && panel?.value?.startsWith('/'));
  const selected = resolvePhotoFolder(panel?.value ?? '', quick, root);
  const same = path => !!path && folderKey(path) === folderKey(openedDirectory?.path);
  const locked = !!busy;
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (picking) return;
    if (!panel) {
      opener.current?.focus();
      opener.current = null;
    } else if (scanning) cancel.current?.focus();
    else if (quick) {
      field.current?.focus();
      field.current?.select();
    } else submit.current?.focus();
  }, [panel?.mode, busy]);

  function close() {
    if (picking) return;
    pending.current?.abort();
    pending.current = null;
    setLoaded(null);
    setBusy('');
    setPanel(null);
  }
  function showOptions(event) {
    if (pending.current) return;
    opener.current = event.currentTarget;
    setPanel({ mode: 'quick', value: '' });
  }
  function resume(event, folder, project) {
    if (pending.current) return;
    opener.current = event.currentTarget;
    const target = { lastTab: project?.id ?? 'home', resumeEdit: !!project?.edit, resumeProject: !!project };
    if (same(folder.path)) {
      openedDirectory = { ...openedDirectory, ...target };
      setData(openedDirectory);
      return;
    }
    review(folder.path, project);
  }
  function review(path, project) {
    const result = resolvePhotoFolder(path, false, root);
    if (result.issue) setPanel({ mode: 'quick', value: path, error: t(result.issue), invalid: true });
    else setPanel({ mode: 'review', value: result.path, project });
  }
  async function browse(event) {
    if (pending.current) return;
    if (!panel) opener.current = event.currentTarget;
    const controller = new AbortController();
    pending.current = controller;
    setBusy('picking');
    try {
      // The desktop picker has no initial-path argument. Call it in the click event itself.
      const value = await ctx.get('uiWorkspace').pickDirectory();
      if (!controller.signal.aborted && value) review(value);
    } catch {
      if (!controller.signal.aborted) setPanel({ mode: 'quick', value: panel?.value ?? '', error: t('pickerFallback') });
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        if (!controller.signal.aborted) setBusy('');
      }
    }
  }
  function scanError(error) {
    const key = {
      INVALID_PATH: 'folderNameError', OUTSIDE_SCOPE: 'invalidPath', ENOENT: 'missingFolder',
      ENOTDIR: 'missingFolder', EPERM: 'lockedFolder', EACCES: 'lockedFolder', UNSAFE_DIRECTORY: 'linkedFolder',
      DIRECTORY_TOO_LARGE: 'restartHost', EMPTY_DIRECTORY: 'emptyFolder', BUSY: 'folderBusy',
    }[error.code];
    return key ? t(key) : error.message || t('actionFailed');
  }
  async function scan(event) {
    event.preventDefault();
    if (pending.current || !selected.path || panel.invalid) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy('indexing');
    setLoaded(null);
    setPanel({ ...panel, error: '' });
    let stagedId, stream;
    function cancelStage() {
      if (!stagedId) return;
      void callHost({ method: 'cancelScan', scanId: stagedId }).catch(() => {});
      stagedId = null;
    }
    try {
      let scan = await callHost({ method: 'scan', path: selected.path, confirmed: true,
        requirePhotos: true, view: 'workbench', batched: true }, controller.signal);
      if (scan.nextOffset != null) {
        stagedId = scan.scanId;
        controller.signal.addEventListener('abort', cancelStage, { once: true });
        const index = [], relations = [];
        // Keep the same IDs and thumbnail records as pages arrive. In particular
        // an open lightbox can advance into a newly loaded page without a reset.
        stream = { scanId: stagedId, name: selected.name, path: selected.path, index,
          ids: [], pages: [], byId: new Map(), thumbnails: thumbnailRecords([]),
          catalog: { relations, files: [] }, indexing: true, exploring: false };
        while (true) {
          controller.signal.throwIfAborted();
          if (scan.scanId !== stagedId || !scan.index?.length) throw new Error(t('actionFailed'));
          index.push(...scan.index);
          for (const relation of scan.relations) relations.push(relation);
          const ids = [];
          for (const row of scan.index) {
            for (const file of row.files) stream.catalog.files.push(file);
            if (!isPhoto(row)) continue;
            stream.byId.set(row.assetId, row);
            ids.push(row.assetId);
          }
          if (ids.length) {
            stream.thumbnails.append(scan.index);
            stream.ids.push(...ids);
            stream.pages.push(ids);
          }
          if (scan.nextOffset == null) break;
          if (scan.nextOffset !== index.length) throw new Error(t('actionFailed'));
          setLoaded({ stream, count: stream.ids.length, total: scan.totalPhotos });
          scan = await callHost({ method: 'scanNext', scanId: stagedId, offset: index.length }, controller.signal);
        }
        scan = { ...scan, index, relations };
        stagedId = null;
      }
      if (controller.signal.aborted) return;
      // Older hosts still return the full catalog. The UI only needs file
      // names for related files and a count of all physical files.
      const result = scan.catalog ? scan : { ...scan, catalog: stream?.catalog ?? { files: scan.index.flatMap(row => row.files), relations: scan.relations } };
      const recent = { path: result.path, name: selected.name, count: result.index.filter(isPhoto).length };
      recentPhotoFolders = [recent, ...recentPhotoFolders.filter(row => folderKey(row.path) !== folderKey(recent.path))].slice(0, 5);
      const resume = panel.project && folderKey(result.path) === folderKey(selected.path);
      openedDirectory = resume ? { ...result, lastTab: panel.project.id, resumeEdit: panel.project.edit, resumeProject: true } :
        same(result.path) ? { ...result, lastTab: openedDirectory.lastTab } : result;
      setData(openedDirectory);
      setLoaded(stream?.exploring ? { stream, count: stream.ids.length, total: stream.ids.length, ready: true } : null);
      setPanel(null);
    } catch (error) {
      if (!controller.signal.aborted) {
        setLoaded(null);
        setPanel({ ...panel, error: scanError(error) });
      }
    } finally {
      controller.signal.removeEventListener('abort', cancelStage);
      cancelStage();
      if (pending.current === controller) {
        pending.current = null;
        if (!controller.signal.aborted) setBusy('');
      }
    }
  }
  const options = start && !recentPhotoFolders.length
    ? (t('localeCode') === 'zh' ? '粘贴路径' : 'Paste path') : t('folderOptions');
  const trigger = h('div', { className: 'pf-switch', role: 'group', 'aria-label': t('folderTitle') },
    button(h('span', null, folderIcon('folder'), picking && !panel ? t('picking') : t('choose')), browse, {
      'aria-haspopup': 'dialog', disabled: locked, onKeyDown: event => {
        if (event.key === 'ArrowDown') { event.preventDefault(); showOptions(event); }
      },
    }),
    button(start ? h('span', null, folderIcon('paste'), t('localeCode') === 'zh' ? '粘贴路径' : 'Paste path') : folderIcon('down', 15), showOptions, { title: options, 'aria-label': options,
      'aria-haspopup': 'dialog', 'aria-expanded': quick, disabled: locked }));
  if (loaded) return { trigger, dialog: null, resume, locked, loaded, exitPreview: close };
  if (!panel) return { trigger, dialog: null, resume, locked };

  const error = panel.error || (panel.value.trim() && selected.issue && t(selected.issue));
  const copy = h('div', { id: 'pf-permission', className: 'pf-permission' }, folderIcon('shield', 16),
    h('div', null, h('p', null, t('scope')), h('p', null, t('permit'))));
  const recent = quick && recentPhotoFolders.length > 0 && h('section', { className: 'pf-recents', 'aria-label': t('recentFolders') },
    row('phg-between', h('h3', null, t('recentFolders')), button(t('forgetFolders'), async () => {
      try { await update({ forget: true }); }
      catch (e) { setPanel({ ...panel, error: e.message }); }
    }, { className: 'ps-link', disabled: locked })),
    recentPhotoFolders.map(item => button(h('span', { className: 'pf-item' },
      folderIcon('folder', 19),
      h('span', { className: 'pf-name' }, h('strong', null, item.name), h('small', null, item.path)),
      h('small', null, same(item.path) ? t('currentFolder') : item.count + ' ' + t('shots')), folderIcon('next', 14)),
    () => review(item.path), { key: item.path, title: item.path, disabled: locked })));
  const details = quick ? h('div', { className: 'pf-edit' },
    h('label', { htmlFor: 'pf-path' }, t('path')),
    h('div', { className: 'pf-input' },
      h('input', { id: 'pf-path', ref: field, type: 'text', value: panel.value, disabled: locked, autoComplete: 'off',
        spellCheck: false, placeholder: posix ? (t('localeCode') === 'zh' ? '例如 ~/Pictures/旅行' : '~/Pictures/Trip') :
          t('localeCode') === 'zh' ? '例如 E:\\旅行照片' : 'E:\\Travel', 'aria-invalid': !!error, 'aria-describedby': 'pf-path-help',
        onKeyDown: e => { if (e.key === 'Enter' && e.nativeEvent?.isComposing) e.preventDefault(); },
        onChange: e => setPanel({ mode: 'quick', value: e.target.value }) }),
      button(t(picking ? 'picking' : 'browse'), browse, { disabled: locked })),
    h('p', { id: 'pf-path-help', className: error ? 'phg-error' : 'phg-muted', role: error ? 'alert' : 'status' },
      error || selected.path || (posix ? t('folderHintMac') : t('folderHint')))) :
    h('div', { className: 'pf-review' },
      h('div', { className: 'pf-location' }, h('span', { className: 'pf-icon' }, folderIcon('folder', 26)),
        h('div', { className: 'pf-name' }, h('strong', null, selected.name), h('small', null, selected.path))),
      row('pf-edit-links', button(t(picking ? 'picking' : 'reselect'), browse, { disabled: locked }),
        button(t('editPath'), () => setPanel({ mode: 'quick', value: panel.value }), { disabled: locked })),
      error && h('p', { role: 'alert', className: 'phg-error' }, error));
  const inside = h('section', { role: primitives.Modal ? undefined : 'dialog', 'aria-modal': primitives.Modal ? undefined : true, 'aria-label': t('folderTitle'), className: 'pf-panel',
    'aria-describedby': 'pf-permission', tabIndex: -1, ref: dialogRef,
    onKeyDown: primitives.Modal ? undefined : e => { if (!e.nativeEvent?.isComposing) trapKeys(e, dialogRef.current, close); } },
    h('header', { className: 'phg-row phg-between' }, h('h2', null, t('folderTitle')),
      button(folderIcon('close', 18), close, { className: 'pf-close', 'aria-label': t('close'), disabled: picking })),
    h('form', { onSubmit: scan },
      h('div', { className: 'pf-scroll', key: panel.mode }, details,
        panel.project && h('p', { className: 'pw-target' }, (t('localeCode') === 'zh' ? '授权后继续 · ' : 'Continue after approval · ') + panel.project.name),
        copy, recent,
        settings && h('div', { className: 'pf-cache' },
          toggleControl(t(settings.cache && !settings.available ? 'cacheUnavailable' : 'useCache'), settings.cache,
            cache => update({ cache }).catch(error => setPanel({ ...panel, error: error.message })), locked),
          settings.available && button(t('localeCode') === 'zh' ? '清除全部 AI 描述' : 'Clear all AI notes', async () => {
            try { await update({ clearNotes: true }); setPanel({ ...panel, cleared: true }); }
            catch (error) { setPanel({ ...panel, error: error.message }); }
          }, { className: 'ps-link', disabled: locked }),
          settings.available && button(t('clearCache'), async () => {
            try { await update({ clear: true }); setPanel({ ...panel, cleared: true }); }
            catch (error) { setPanel({ ...panel, error: error.message }); }
          }, { className: 'ps-link', disabled: locked }),
          panel.cleared && h('small', { role: 'status' }, t('cacheCleared')))),
      h('footer', null, button(t('cancel'), close, { className: 'phg-quiet', ref: cancel, disabled: picking }),
        h('button', { type: 'submit', className: 'phg-primary', ref: submit, disabled: locked || !selected.path || panel.invalid,
          'aria-describedby': 'pf-permission' },
          scanning ? h('span', { role: 'status' }, t('indexing')) : t(same(selected.path) ? 'selectAgain' : 'scan')))));
  const dialog = primitives.Modal ?
    h(primitives.Modal, { open: true, headless: true, className: 'phg-folder-modal',
      title: t('folderTitle'), onClose: () => { if (!locked) close(); } },
    h('div', { className: 'phg phg-host-dialog', 'data-tone': tone }, inside)) :
    h('div', { className: 'pf-shade', onClick: e => {
      if (!locked && e.target === e.currentTarget) close();
    } }, inside);
  return { trigger, dialog, resume, locked };
}
