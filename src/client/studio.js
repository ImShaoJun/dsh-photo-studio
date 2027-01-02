function SelectionMenu({ label, icon, entries }) {
  const [open, setOpen] = useState(false);
  return h(primitives.Menu, {
    open, align: 'end', portal: true, autoFocus: true,
    anchor: button(icon, () => setOpen(value => !value), { className: 'ps-link pr-tone', title: label,
      'aria-label': label, 'aria-expanded': open, 'aria-haspopup': 'menu' }),
    items: entries.map(({ id, label, icon, disabled }) => ({ id, label, icon, disabled })),
    onClose: () => setOpen(false),
    onSelect: id => {
      const item = entries.find(entry => entry.id === id);
      if (item && !item.disabled) { setOpen(false); item.run(); }
    },
  });
}

// Embedded in apply(ctx). A tab is a task, the source album, or the new-task form.
// Drafts, pending calls, replacements and errors belong to their task, never to the open tab.
function useStudio({ data, resetScope, creating, assistant, desk = 'dark', setDesk, byId, filtered, selected, root, thumbnailView, retainCard, open, close, onSaved, photoMenu }) {
  const demo = data.scanId === 'sample';
  const zh = t('localeCode') === 'zh';
  const say = (cn, en) => zh ? cn : en;
  const [tasks, setTasks] = useState([]);
  const [showOriginals, setShowOriginals] = useState(false);
  const [temporary, setTemporary] = useState(null);
  const [opening, setOpening] = useState(false);
  const [pickingSingle, setPickingSingle] = useState(false);
  const loadingSingle = useRef(false);
  const returnScroll = useRef(null);
  const panelWidth = useRef(null);
  const pictures = useRef({ cache: new Map(), running: null });
  // Only committed standalone adjustments belong in the gallery. A message,
  // a trial, or a photo used in a selection is not a saved independent edit.
  const savedEdits = useMemo(() => {
    const edits = new Map();
    for (const owner of tasks) {
      if (!owner.direct || owner.stale || !owner.currentId) continue;
      const assetId = owner.assetIds[0], entry = owner.photoEdits?.[assetId];
      if (!entry?.saved || edits.has(assetId)) continue;
      const engine = entry.savedEngine ?? 'quick';
      const params = { scanId: data.scanId, versionId: owner.currentId, assetId, engine };
      edits.set(assetId, {
        preview: { ...params, task: owner, pictures: pictures.current, say },
        detail: signal => outputRequest(pictures.current, { ...params, method: 'savedThumbnail',
          detail: true, taskId: owner.id, revision: owner.revision }, signal),
      });
    }
    return edits;
  }, [tasks, data.scanId, zh]);
  const gallery = { edits: savedEdits, originals: showOriginals };
  const [artVersion, setArtVersion] = useState(null);
  const [artTarget, setArtTarget] = useState('');
  const [hideArtHelp, setHideArtHelp] = useState(false);
  const [page, setPage] = useState('loading');
  const [loadError, setLoadError] = useState('');
  const [sessions, setSessions] = useState({});
  const [form, setForm] = useState({});
  const inflight = useRef(new Map()), lifetime = useRef(null), active = useRef('loading');
  const matching = useRef(null);
  const album = data.index.filter(isPhoto);
  const all = album.map(item => item.assetId);
  const task = tasks.find(item => item.id === page) ?? (temporary?.id === page ? temporary : null);
  const current = taskVersion(task), approved = task?.confirmedId ? taskVersion(task, task.confirmedId) : null;
  const chosen = current?.items.map(item => item.assetId) ?? [];
  // At most MAX_SELECTION small library thumbnails, shared with the sync
  // picker. Never ask ART to render neighboring RAW files while editing.
  useEffect(() => {
    if (demo || !retainCard || sessions[page]?.panel !== 'photo') return;
    const releases = chosen.map(id => retainCard(id, id === sessions[page].editId));
    return () => releases.forEach(release => release?.());
  }, [page, current?.id, sessions[page]?.panel]);
  const session = sessions[page] ?? {};
  const { busy, error, slot, panel, manual, comparing } = session;
  const pending = Boolean(busy);
  const source = task?.assetIds ?? all;
  const spare = source.filter(id => !chosen.includes(id));
  const liked = task?.likedIds ?? [];
  // Selection belongs to a position in this task. After a replacement the
  // same position stays selected. Never carry an index past a shorter cut.
  const index = Math.min(session.pick ?? 0, chosen.length - 1);
  const activeId = chosen[index];
  const held = !!activeId && task.lockedIds.includes(activeId);
  const draftText = session.draft?.trim() ?? '';
  const typed = current ? taskIntent(task, draftText) : {};
  // An explicit number always wins over the selected photo. Narrow short,
  // deictic requests before computing both the disclosure and the payload.
  if (activeId && slot == null && !typed.missing && !typed.discuss && !typed.fromCurrent) {
    if (typed.choosePhoto && /这张|当前|选中|this (?:one|photo)/i.test(draftText) && session.mode !== 'ask') {
      typed.photo = index;
      delete typed.choosePhoto;
    } else if (typed.slot == null && typed.count == null && !typed.pinIds && (!session.mode || session.mode === 'all') &&
        !/(?:第|整组|这组|所有|全部|[0-9]+\s*号|photo\s*\d)/i.test(draftText) &&
        /^(?:请|帮我)?(?:换一张|换张|换掉这张|把这张换|这张再?换|换个|replace this)/i.test(draftText)) {
      typed.slot = index;
    }
  }
  const refersBack = /上(?:一)?版|刚才|之前那张|先前|previous|last version/i.test(draftText);
  const photoIndex = refersBack ? undefined : typed.photo;
  const focused = photoIndex != null ? chosen[photoIndex] : null;
  const question = !!current && (focused != null || typed.choosePhoto || session.mode === 'ask' ||
    (!session.mode && slot == null && !requestsPickChange(draftText, typed)));
  const fromCurrent = !question && !!current && slot == null && (session.mode === 'current' || (!session.mode && typed.fromCurrent));
  const previous = question && refersBack && !typed.choosePhoto && current.parentId && taskVersion(task, current.parentId);
  const compareIndex = typed.photo ?? index;
  const alternate = previous?.items?.[compareIndex]?.assetId;
  const canCompare = alternate && !chosen.includes(alternate);
  const comparePrevious = canCompare && session.comparePhoto === alternate;
  const discussionIds = comparePrevious ? [...chosen, alternate] : chosen;
  const replaceSlot = question || fromCurrent ? null : slot ?? typed.slot;
  const lockedTarget = replaceSlot != null && task.lockedIds.includes(chosen[replaceSlot]);
  const fastRange = replaceSlot != null ? replacementRange(task, replaceSlot, byId) : source;
  const reviewMode = question ? 'quick' : session.reviewMode ?? 'quick';
  const imagePreference = item => sessions[item.id]?.withImages ?? item.withImages ?? taskVersion(item)?.withImages ?? true;
  const sendImages = task && imagePreference(task);
  const localSearch = task && !question && !fromCurrent &&
    assistant.retrieval?.(source, sendImages, reviewMode, draftText, task, replaceSlot, session.fullRange);
  const scopeIds = focused ? [focused] : question ? discussionIds : fromCurrent ? chosen :
    session.fullRange || reviewMode === 'full' || localSearch ? source : fastRange;
  const canReview = sendImages && assistant.canAttach && scopeIds.some(id => byId.get(id)?.hasPreview);
  const method = reviewMode === 'fine' && !canReview ? 'quick' : reviewMode;
  const version = v => say('第 ' + v.number + ' 版', 'Version ' + v.number);
  const position = i => say('第 ' + (i + 1) + ' 张', 'Photo ' + (i + 1));
  const count = n => say(n + ' 张', n + (n === 1 ? ' photo' : ' photos'));
  const label = id => {
    const item = byId.get(id);
    return demo ? say(item.caption, item.captionEn) : item.name;
  };
  const sourceName = v => v.source === 'ai' ? say('AI 选片', 'AI picks') :
    v.source === 'example' ? say('示例选片', 'Sample picks') : say('你的选择', 'Your picks');
  const newLabel = say('自己选片', 'Choose manually');
  const timelineLabel = say('选片记录', 'Selection history');
  const title = demo ? say('海岸两日', 'Two days by the sea') : data.path.split(data.path.startsWith('/') ? '/' : /[\\/]/).at(-1);
  const imageCount = ids => ids.filter(id => byId.get(id)?.hasPreview).length;
  const includeThumbnails = (enabled, total) => enabled !== false && total > 0;
  const revisionKey = tasks.map(item => item.id + '/' + item.revision).join(',');
  function patch(id, next) {
    setSessions(before => ({ ...before, [id]: { ...before[id], ...next } }));
  }
  function go(id) {
    setPickingSingle(false);
    active.current = id;
    setPage(id);
    if (id !== 'create') onSaved({ lastTab: id, resumeEdit: false, resumeProject: false });
  }
  async function singlePhoto(id) {
    if (opening || loadingSingle.current) return;
    const origin = page, signal = lifetime.current.signal;
    const center = root.current?.querySelector('.phg-center');
    const scroll = center?.scrollTop ?? 0;
    loadingSingle.current = true;
    setOpening(true);
    close();
    try {
      const result = await callHost({ method: 'openSinglePhoto', scanId: data.scanId, assetId: id }, signal);
      if (signal.aborted || active.current !== origin) return;
      const target = result.task, entry = target.photoEdits?.[id];
      if (result.temporary) setTemporary(target); else remember(target);
      setPickingSingle(false);
      const recent = entry?.messages?.findLast(m => m.adjustments && (!entry.savedAt || m.createdAt > entry.savedAt));
      const engine = artVersion ? recent?.engine ?? entry?.savedEngine ?? entry?.plan?.engine ??
        (result.camera ? 'art-camera' : 'art') : 'quick';
      patch(target.id, { panel: 'photo', editId: id, camera: result.camera, engine,
        returnPage: origin === 'library' ? origin : 'home', returnScroll: scroll, photoTone: recent?.adjustments ?? entry?.saved,
        photoBefore: recent?.before ?? entry?.savedBefore, photoDraft: '', notice: '', error: '',
        editSource: 'text', guided: false, withImages: false });
      active.current = target.id;
      setPage(target.id);
    } catch (err) {
      if (!signal.aborted) setLoadError({ message: err.message });
    } finally {
      loadingSingle.current = false;
      if (!signal.aborted) setOpening(false);
    }
  }
  function singleAction(id) {
    const item = byId.get(id);
    if (!item || !isPhoto(item)) return null;
    const existing = tasks.some(t => t.direct && !t.stale && t.assetIds[0] === id);
    return button(word('tune', existing ? say('继续修图', 'Resume edit') : say('修图', 'Edit')),
      () => singlePhoto(id), { className: 'po-single', disabled: opening || pending,
        title: say('独立修图，不影响其他任务', 'Edit separately from your other tasks') });
  }
  function remember(item) {
    setTasks(old => old.some(prev => prev.id === item.id)
      ? old.map(prev => prev.id === item.id && prev.revision <= item.revision ? item : prev)
      : [...old, item]);
  }
  function receiveTask(item, origin = 'library') {
    remember(item);
    // A gallery request may finish after the user has started work on a different task.
    if (active.current === origin) go(item.id);
  }
  async function cameraAvailable(target, id, signal) {
    const row = byId.get(id);
    if (!pairedRw2(row)) return hasCameraPreview(row);
    const reply = await callHost({ method: 'photoEditSource', taskId: target.id, revision: target.revision,
      versionId: target.currentId, scanId: data.scanId, assetId: id }, signal);
    return reply.camera === true;
  }
  async function reload(signal, initial) {
    try {
      const result = await callHost({ method: 'listTasks', scanId: data.scanId }, signal);
      if (signal.aborted) return;
      setLoadError('');
      setArtVersion(result.artVersion ?? null);
      setArtTarget(result.artTarget ?? '');
      if (!initial) {
        for (const item of result.tasks) remember(item);
        return;
      }
      setTasks(result.tasks);
      const last = result.tasks.find(item => item.id === data.lastTab);
      if (last && !last.stale && !last.direct && data.resumeProject && !data.resumeEdit) {
        if (!last.currentId) patch(last.id, { panel: 'manual', manual: [] });
        else if (last.currentId === last.confirmedId) patch(last.id, { panel: last.rawOnly ? 'files' : 'output' });
      }
      if ((data.resumeEdit || last?.direct) && last && !last.stale) {
        const id = taskActivity(last).photo;
        if (id && byId.has(id)) {
          const entry = last.photoEdits[id];
          const latest = entry.messages?.findLast(m => m.adjustments);
          const recent = latest && (!entry.savedAt || latest.createdAt > entry.savedAt) ? latest : null;
          const camera = !!result.artVersion && await cameraAvailable(last, id, signal);
          if (signal.aborted) return;
          const selected = recent?.engine ?? entry.savedEngine ?? entry.plan?.engine ?? (camera ? 'art-camera' : 'art');
          const engine = result.artVersion ? selected : 'quick';
          patch(last.id, { panel: 'photo', editId: id, engine, camera, editSource: 'text',
            photoTone: recent?.adjustments ?? entry.saved, photoBefore: recent?.before ?? entry.savedBefore,
            guided: usesArt(engine) && entry.plan?.versionId === last.currentId && entry.plan?.state !== 'done' });
        }
      }
      go(data.lastTab === 'library' ? 'library' : last?.id ?? 'home');
    } catch (e) {
      if (signal.aborted) return;
      setLoadError({ message: e.message, outdated: e.code === 'OUTDATED_HOST' });
      if (initial) go('library');
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void reload(controller.signal, true);
    return () => {
      controller.abort();
      matching.current?.abort();
      for (const call of inflight.current.values()) call.abort();
      inflight.current.clear();
    };
  }, [data.scanId]);
  useEffect(() => {
    const el = root.current?.querySelector('.phg-center');
    if (el) el.scrollTop = returnScroll.current ?? 0;
    if (returnScroll.current != null) {
      const position = returnScroll.current;
      returnScroll.current = null;
      const frame = requestAnimationFrame(() => { if (el) el.scrollTop = position; });
      return () => cancelAnimationFrame(frame);
    }
  }, [page, panel, comparing, slot, task?.currentId, current?.discussion?.length]);
  // Filters and narrow panes wrap the controls onto additional lines. Keep
  // group headers and keyboard scrolling aligned with their actual height.
  useEffect(() => {
    if (page !== 'library' || typeof ResizeObserver === 'undefined') return;
    const center = root.current?.querySelector('.phg-center');
    const tools = center?.querySelector('.ps-library-tools');
    if (!tools) return;
    const measure = () => center.style.setProperty('--gallery-tools-height', tools.offsetHeight + 'px');
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(tools);
    return () => {
      observer.disconnect();
      center.style.removeProperty('--gallery-tools-height');
    };
  }, [page]);
  useEffect(() => {
    if (!activeId || panel || slot != null) return;
    const selected = root.current?.querySelector('.pr-print[aria-pressed=true]');
    const list = selected?.closest('.pr-inspector .pr-prints, .pr-grid');
    if (list) {
      const item = selected.getBoundingClientRect(), box = list.getBoundingClientRect();
      if (item.top < box.top || item.bottom > box.bottom) list.scrollTop += item.top - box.top - 6;
      if (item.left < box.left || item.right > box.right) list.scrollLeft += item.left - box.left - 6;
    }
  }, [activeId, page, panel, slot, session.inspect, session.refine, session.reasoning, task?.currentId]);

  async function mutate(target, method, payload, after = {}) {
    const key = target?.id ?? 'create';
    if (inflight.current.has(key)) return;
    const controller = new AbortController();
    const signal = controller.signal;
    const alive = lifetime.current.signal;
    inflight.current.set(key, controller);
    patch(key, { busy: method, error: '', notice: '', progress: '' });
    try {
      const identity = target ? { taskId: key, revision: target.revision } : {};
      const result = await callHost({ method, scanId: data.scanId, ...identity, ...payload }, signal,
        method === 'suggestTask' && (payload.localSearch || payload.visualPlan || (!payload.discuss && !payload.fromCurrent && target.assetIds.length > AI_BATCH_SIZE))
          ? progress => patch(key, { progress }) : undefined);
      if (alive.aborted) return;
      if (signal.aborted) throw signal.reason;
      remember(result.task);
      if (method === 'savePhotoEdit' && result.task.direct) setShowOriginals(false);
      patch(key, after);
      return result.task;
    } catch (e) {
      if (alive.aborted) return;
      if (signal.aborted || e.code === 'TASK_CONFLICT') await reload(alive, false);
      if (alive.aborted) return;
      if (signal.aborted) patch(key, { notice: method === 'suggestTask' ? say('已取消这轮选片。', 'Round cancelled.') :
        say('已停止，已完成的调整保留在修图记录中。', 'Stopped. Completed edits are in history.') });
      else patch(key, { error: e.message });
    } finally {
      if ((method === 'suggestTask' || method === 'askPhoto') && assistant.indexed && !alive.aborted) assistant.refresh();
      if (inflight.current.get(key) === controller) {
        inflight.current.delete(key);
        if (!alive.aborted) patch(key, { busy: null });
      }
    }
  }
  function suggest(target, request, options = {}) {
    const state = sessions[target.id] ?? {};
    const version = taskVersion(target);
    const replace = state.slot ?? options.slot;
    const range = options.discuss ? discussionIds : options.fromCurrent && version ? version.items.map(item => item.assetId)
      : replace != null && !localSearch && !state.fullRange && method !== 'full' ? replacementRange(target, replace, byId) : target.assetIds;
    const withImages = assistant.canAttach && includeThumbnails(options.withImages ?? imagePreference(target), imageCount(range));
    const payload = {
      request: request.trim(), reviewMode: method, visualPlan: assistant.plan?.(range, withImages, state.direct),
      localSearch: options.discuss || options.fromCurrent ? undefined : localSearch || undefined,
      withImages, preference: assistant.preference, fullRange: !!state.fullRange,
      slot: options.discuss ? undefined : state.slot ?? options.slot, pinIds: options.discuss ? [] : options.pinIds ?? state.pinIds,
      ...(options.discuss && comparePrevious && { previousSlot: compareIndex }),
      count: options.count, addOnly: options.addOnly, discuss: options.discuss, fromCurrent: options.fromCurrent };
    if (!payload.request || assistant.missing || inflight.current.has(target.id)) return;
    patch(target.id, { draft: payload.request, withImages, pinIds: payload.pinIds });
    return mutate(target, 'suggestTask', payload, { draft: '', panel: '', manual: null, slot: null, pinIds: [], comparePhoto: null,
      mode: options.discuss && state.mode === 'ask' ? 'ask' : '', matches: null,
      refine: !!options.discuss, reasoning: false, ...(payload.slot != null && { pick: payload.slot }),
      fullRange: false, direct: false, reviewMode: 'quick' });
  }
  async function editPhoto(id, request, send = false, latest = task, reset = false) {
    if (pending || !chosen.includes(id) || inflight.current.has(page)) return;
    const moving = panel === 'photo';
    if (moving && (active.current !== page || latest.currentId !== current.id)) return;
    let camera = hasCameraPreview(byId.get(id));
    if (artVersion && pairedRw2(byId.get(id))) {
      const controller = new AbortController();
      inflight.current.set(page, controller);
      patch(page, { busy: 'photoEditSource', error: '' });
      try {
        camera = await cameraAvailable(latest, id, controller.signal);
        if (controller.signal.aborted || active.current !== page) return;
      } catch (error) {
        if (!controller.signal.aborted) patch(page, { error: error.message });
        return;
      } finally {
        if (inflight.current.get(page) === controller) {
          inflight.current.delete(page);
          if (!controller.signal.aborted) patch(page, { busy: null });
        }
      }
    }
    const keep = !reset && session.editId === id;
    const entry = latest.photoEdits?.[id];
    const tone = keep ? session.photoTone : entry?.saved;
    // A previous conversation alone must not override the camera default.
    const returnPanel = moving ? session.returnPanel : panel === 'output' ? 'output' : '';
    const initialEngine = (returnPanel === 'output' && session.outputSources?.[id]) || (camera ? 'art-camera' : 'art');
    const engine = !artVersion ? 'quick' : (keep ? session.engine : entry?.savedEngine) ?? initialEngine;
    // Restore the draft together with its disclosure. A fresh rendering may
    // differ after a switch, so attaching the current render needs a new opt-in.
    const drafts = moving ? { ...session.editDrafts, [session.editId]: {
      text: session.photoDraft ?? '', strength: session.photoStrength, guided: session.guided,
      source: session.editSource === 'render' ? 'text' : session.editSource ?? 'text',
    } } : {};
    const restored = drafts[id];
    const input = send ? focusedInput(id) : assistant.editInput(id, usesArt(engine), restored?.source, sendImages);
    patch(page, { panel: 'photo', editId: id, slot: null, comparing: null, engine, camera, editSource: input.source, focusInput: null,
      returnPanel, pick: chosen.indexOf(id), switching: moving && !reset, editDrafts: drafts, editEpoch: (session.editEpoch ?? 0) + 1,
      returnScroll: moving ? session.returnScroll : root.current?.querySelector('.phg-center')?.scrollTop,
      guided: !send && usesArt(engine) && (restored?.guided ?? entry?.plan?.versionId === current.id),
      photoBefore: keep ? session.photoBefore : entry?.savedBefore,
      photoTone: tone, photoDraft: request ?? restored?.text ?? '', photoStrength: restored?.strength ?? 'natural',
      draft: request ? '' : session.draft, mode: '', notice: '', error: '' });
    if (request && send) void askPhoto(id, request, tone, engine, input, 'natural', keep ? session.photoBefore : entry?.savedBefore);
  }
  function focusedInput(id) {
    const requested = session.focusInput?.id === id ? session.focusInput.source : null;
    return assistant.editInput(id, false, requested, sendImages);
  }
  function focusControl(id) {
    const input = focusedInput(id);
    return row('pe-focus-source', assistant.referencePicker(input, source => patch(page, { focusInput: { id, source } }), pending),
      h('span', { className: 'ps-notice' }, input.notice),
      assistant.editing.preference && small(say('已启用修图偏好', 'Edit preferences on')));
  }
  async function askPhoto(id, request, tone, engine, input, strength, before) {
    if (assistant.missing || pending) return;
    const target = taskIntent(task, request);
    if (target.missing || (target.photo != null && chosen[target.photo] !== id)) {
      patch(page, { error: say('正在处理另一张照片，请返回选片后选择要修的那张。', 'Return to the picks to work on a different photo.') });
      return;
    }
    const { withImages, reviewRender, visualPlan } = input;
    const question = request || say('这张照片该如何修？给出具体建议和一组试调参数。', 'How would you edit this photo? Suggest preview settings.');
    const result = await mutate(task, 'askPhoto', {
      assetId: id, versionId: current.id, request: question, settings: photoSettings(tone),
      engine, strength, before, reviewRender, withImages, visualPlan, preference: assistant.editing.preference,
    });
    if (!result) return;
    const note = result.photoEdits?.[id]?.messages?.at(-1);
    patch(task.id, { photoDraft: '', direct: false, photoTone: note?.adjustments ?? tone,
      ...(note?.adjustments && { photoBefore: note.before }), notice: '' });
  }
  async function planAction(id, method, settings, request) {
    if (pending || !assistant.canAttach || session.editSource !== 'render' || !usesArt(session.engine)) return;
    const target = taskIntent(task, request || '');
    if (target.missing || (target.photo != null && chosen[target.photo] !== id)) {
      patch(page, { error: say('请返回选片后选择要修的那张。', 'Return to the picks to edit a different photo.') });
      return;
    }
    const plan = task.photoEdits?.[id]?.plan;
    const result = await mutate(task, method, {
      assetId: id, versionId: current.id, engine: session.engine, settings, request,
      ...(method === 'planPhoto' && { before: session.photoBefore }),
      planId: plan?.id, step: plan?.index, preference: assistant.editing.preference,
      withImages: true, reviewRender: true,
    });
    if (!result) return;
    const entry = result.photoEdits[id];
    if (method === 'planPhoto') patch(task.id, { photoDraft: '', direct: false });
    if (method === 'applyPhotoStep') {
      const note = entry.messages.at(-1);
      patch(task.id, { photoTone: note.adjustments, photoBefore: note.before });
    }
    return result;
  }
  async function refreshArt(id, preserveJpeg) {
    if (pending || artVersion || inflight.current.has(page)) return;
    const controller = new AbortController();
    const signal = controller.signal;
    inflight.current.set(page, controller);
    patch(page, { busy: 'refreshArt', error: '', notice: '' });
    try {
      const status = await callHost({ method: 'refreshArt', scanId: data.scanId }, signal);
      if (signal.aborted || active.current !== page) return;
      setArtTarget(status.artTarget ?? '');
      if (!status.artVersion) {
        const pathHint = status.artTarget?.startsWith('darwin-') ?
          say('请将 ART.app 放入「应用程序」，打开一次后重试。', 'Move ART.app to Applications and open it once.') :
          status.artTarget?.startsWith('win32-') ?
            say('请检查 Program Files 下的 ART 目录中是否有版本文件夹和 ART-cli.exe。', 'Look for ART-cli.exe in the ART version folder under Program Files.') :
            say('请检查安装位置后再试。', 'Check the installation folder and retry.');
        patch(page, { notice: say('还没找到 ART。', 'ART not found. ') + pathHint });
        return;
      }
      const camera = await cameraAvailable(task, id, signal);
      if (signal.aborted || active.current !== page) return;
      const saved = task.photoEdits?.[id]?.savedEngine;
      const keep = byId.get(id).hasPreview && (preserveJpeg || saved === 'quick');
      const engine = keep ? 'quick' : camera && saved !== 'art' ? 'art-camera' : 'art';
      setArtVersion(status.artVersion);
      patch(page, { engine, camera, ...(keep ? {} : { editSource: 'text', guided: false }),
        notice: 'ART ' + status.artVersion + (keep
          ? say(' 已就绪。保留了当前 JPEG，切换「显影方式」可用 RAW。', ' ready. Kept your JPEG edit. Select RAW under Source.')
          : say(' 已就绪，已切换到 RAW。', ' ready. Switched to RAW.')) });
    } catch (e) {
      if (!signal.aborted) patch(page, { error: e.code === 'OUTDATED_HOST' ? t('restartHost') : e.message });
    } finally {
      if (inflight.current.get(page) === controller) {
        inflight.current.delete(page);
        if (!signal.aborted) patch(page, { busy: null });
      }
    }
  }
  function retouch(id) {
    const settings = photoSettings(session.photoTone ?? task.photoEdits?.[id]?.saved);
    const draft = session.photoDraft ?? '';
    const engine = artVersion && usesArt(session.engine) ? session.engine : 'quick';
    const guided = usesArt(engine) && session.guided;
    const input = assistant.editInput(id, usesArt(engine), session.editSource, false);
    const sequence = !task.direct && chosen.length > 1 ? {
      ids: chosen, index: chosen.indexOf(id), label, error, scanId: data.scanId, rendering: pictures.current,
      previous: task.photoEdits?.[chosen[chosen.indexOf(id) - 1]]?.saved,
      thumbnail: key => thumbnailView(byId.get(key), true),
      eligible: key => {
        const row = byId.get(key), saved = task.photoEdits?.[key];
        if (saved?.saved && !usesArt(saved.savedEngine)) return !!row.hasPreview;
        return artVersion ? row.hasPreview || hasRaw(row) : !saved?.saved && !!row.hasPreview;
      },
      move: (key, updated) => editPhoto(key, undefined, false, updated ?? task),
      copy: values => patch(page, { copiedTone: { versionId: current.id, id, values: photoSettings(values) },
        notice: say('已复制第 ' + (chosen.indexOf(id) + 1) + ' 张的调整，可粘贴到本组其他照片。', 'Copied settings for this set.') }),
      clipboard: session.copiedTone?.versionId === current.id ? session.copiedTone : null,
      sync: async (targetIds, fields, overwrite) => {
        const updated = await mutate(task, 'syncPhotoEdits', { versionId: current.id, assetId: id,
          settings, targetIds, fields, overwrite });
        if (updated) patch(page, { notice: say('已同步到 ' + count(updated.lastSync.ids.length) + '。点「检查同步」查看前后变化。',
          'Synced ' + count(updated.lastSync.ids.length) + '. Review sync to compare the results.') });
        return !!updated;
      },
      undo: async () => {
        const updated = await mutate(task, 'undoPhotoSync', { versionId: current.id, syncId: task.lastSync.id });
        if (!updated) return;
        if (task.lastSync.ids.includes(id)) await editPhoto(id, undefined, false, updated, true);
        patch(page, { notice: say('已撤销同步，恢复了 ' + count(task.lastSync.ids.length) + '原来的调整。',
          'Sync undone. Restored ' + count(task.lastSync.ids.length) + '.') });
      },
    } : null;
    return h(PhotoEditor, {
      panelWidth,
      key: task.id + '/' + current.id + '/' + id + '/' + session.editEpoch, sequence, data, task, version: current, artVersion, engine, before: photoSettings(session.photoBefore), item: byId.get(id), title: label(id), position: position(chosen.indexOf(id)),
      draft, strength: session.photoStrength, values: settings, pending, feedback: progress(), missing: assistant.missing, deskButton, rendering: pictures.current,
      originalThumbnail: () => thumbnailView(byId.get(id)), switching: !!session.switching,
      artTarget, hideArtHelp, setHideArtHelp, refreshArt: preserve => refreshArt(id, preserve),
      editing: assistant.editing, input,
      controls: locked => assistant.referencePicker(input, editSource => patch(page, { editSource, error: '', notice: '' }), locked),
      guided, allowed: input.reviewRender, busy, camera: !!session.camera,
      planAction: (method, request) => planAction(id, method, settings, request),
      cancelPlan: () => inflight.current.get(task.id)?.abort(),
      paused: () => patch(task.id, { notice: say('已暂停，可检查当前版本，或输入新要求重新规划。', 'Paused. Inspect this edit or change the request.') }),
      patch: next => patch(page, next), say, word,
      askPhoto: (text, strength) => askPhoto(id, text, settings, engine, input, strength, session.photoBefore),
      save: () => mutate(task, 'savePhotoEdit', { assetId: id, versionId: current.id, settings, engine, before: session.photoBefore }),
      backLabel: task.direct ? session.returnPage === 'library' ? say('返回图库', 'Back to library') :
        say('返回目录概览', 'Back to shoot') : session.returnPanel === 'output' ?
          say('返回整组预览', 'Back to export') : say('返回选片', 'Back to picks'),
      back: (toOutput = false) => {
        if (active.current !== page) return;
        if (task.direct) {
          if (session.returnPage === 'library') returnScroll.current = session.returnScroll;
          setTemporary(null);
          setSessions(all => { const next = { ...all }; delete next[page]; return next; });
          go(session.returnPage || 'home');
        } else {
          returnScroll.current = toOutput ? 0 : session.returnScroll;
          patch(page, { panel: toOutput && current === approved ? 'output' : session.returnPanel || '',
            editId: null, photoTone: null, photoBefore: null, editDrafts: null, notice: '', error: '' });
        }
      },
    });
  }
  function submitDraft(e) {
    e.preventDefault();
    const request = session.draft?.trim() || (!current && (task.goal || task.name)) ||
      (!question && slot != null && say('只换' + position(slot) + '，保留其他照片。', 'Replace only ' + position(slot) + '.'));
    if (!request || pending) return;
    if (typed.missing) return patch(page, { error: say('这版只有 ' + count(chosen.length) + '照片。', 'There are only ' + chosen.length + ' photos.') });
    if (focused) return editPhoto(focused, request, true);
    if (typed.choosePhoto) return;
    const intent = question ? { discuss: true } : { ...typed, discuss: false, fromCurrent };
    const feedback = error => patch(page, { error, notice: '' });
    if ('compare' in intent) {
      if (!intent.compare || intent.compare === current.id) return feedback(say('没有其他符合要求的版本可以对比。', 'No other matching version to compare.'));
      patch(page, { draft: '', panel: 'compare', comparing: intent.compare, error: '' });
      return;
    }
    if (intent.reverse) {
      const ids = editableSlots(task).map(i => chosen[i]);
      if (ids.length < 2) return feedback(say('至少要有两张没有锁定的照片才能调换。', 'Unlock at least two photos to reorder.'));
      return savePicks(chosen.map(id => task.lockedIds.includes(id) ? id : ids.pop()), request);
    }
    if (intent.lockOnly) return locks([...new Set([...task.lockedIds, ...intent.pinIds])], { draft: '' });
    if (current && intent.count < task.count && intent.count >= 1 && !intent.pinIds &&
        chosen.slice(0, intent.count).every(id => task.lockedIds.includes(id))) {
      return savePicks(chosen.slice(0, intent.count), request);
    }
    if (lockedTarget) return feedback(say('先解锁这张照片，再换片。', 'Unlock this photo before replacing it.'));
    void suggest(task, request, intent);
  }
  function savePicks(ids, request = '') {
    return mutate(task, 'saveTaskSelection', { assetIds: ids, count: ids.length, request },
      { manual: null, panel: '', slot: null, pinIds: [], mode: '', matches: null, ...(request ? { draft: '' } : {}) });
  }
  function locks(lockedIds, after) {
    return mutate(task, 'setTaskLocks', { lockedIds }, { slot: null, pinIds: [], ...after });
  }
  function toggleLock(id) {
    return locks(task.lockedIds.includes(id) ? task.lockedIds.filter(key => key !== id) : [...task.lockedIds, id]);
  }
  function toggleLike(id) {
    return mutate(task, 'setTaskLike', { assetId: id, liked: !liked.includes(id) });
  }
  function replace(i, id) {
    patch(page, { pick: i });
    return savePicks(chosen.map((existing, j) => j === i ? id : existing));
  }
  function show(panel = '', comparing = null) {
    matching.current?.abort();
    patch(page, { panel, comparing, slot: null, pinIds: [], matches: null, copied: false });
  }
  function openTask(target, compareId) {
    if (target.direct && !target.stale) return singlePhoto(target.assetIds[0]);
    go(target.id);
    if (compareId) patch(target.id, { panel: 'compare', comparing: compareId });
    else if (page === 'home' && !target.currentId && !target.stale && !sessions[target.id]?.busy)
      patch(target.id, { panel: 'manual', manual: sessions[target.id]?.manual ?? [] });
  }
  const selection = new Set(selected);
  const galleryIds = filtered.filter(item => isPhoto(item) && (!selection.size || selection.has(item.assetId))).map(item => item.assetId);
  function fromGallery() {
    if (creating || !galleryIds.length || loadError) return;
    resetScope(galleryIds.length === all.length ? null : galleryIds);
    go('home');
  }
  function pickSingle() {
    if (album.length === 1) return singlePhoto(all[0]);
    go('library');
    setPickingSingle(true);
  }
  function begin(state, preselected = false) {
    const size = state.offered.length;
    const base = Array.from(state.brief.trim().split(/[，。,.！!\n]/)[0].trim() ||
      title + say(' · 精选', ' · Picks')).slice(0, 60).join('');
    const names = new Set(tasks.map(t => t.name));
    let name = base;
    for (let n = 2; names.has(name); n++) name = base + ' · ' + n;
    const requested = Number(state.brief.match(/(\d+)\s*(?:张|photos?)/i)?.[1]);
    const amount = preselected ? size : Math.min(size, MAX_SELECTION, requested || 2);
    setForm({ name, goal: state.brief, count: amount, ids: state.offered, preselected,
      rawOnly: state.rawOnly, withImages: state.withImages, from: page });
    patch('create', { error: '', notice: '', manual: [], limit: amount, sorting: false });
    go('create');
  }

  function glyph(name, size = 16) {
    const paths = {
      heart: 'M20.8 4.6a5.5 5.5 0 0 0-7.8 0l-1 1-1-1a5.5 5.5 0 1 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z',
      tune: 'M4 7h4m4 0h8M4 17h8m4 0h4M8 4v6m8 4v6',
      contrast: 'M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20Zm0 0v20m3-17v14m3-11v8',
      undo: 'M9 5 3 11l6 6M3 11h11a6 6 0 0 1 6 6v2',
      reset: 'M3 5v6h6M3 11a9 9 0 1 1 2.4 7',
      save: 'M4 3h12l5 5v13H3V3Zm3 0v6h9V3M7 21v-8h10v8',
      similar: 'M7 7h14v14H7zM3 16V3h13M7 18l4-4 3 3 3-4 4 4M12 11h.1',
      list: 'M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1',
      back: 'M20 12H4m7-7-7 7 7 7',
      copy: 'M8 8h13v13H8zM4 16H3V3h13v1',
      photos: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z M3 16l5-5 4 4 3-3 6 6 M15 8h.1',
      camera: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM14 9H4m5 0 5 9m-6-3 5-11m-3 11h10m-5 0-5-9m6 3-5 11',
      time: 'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l4 2',
      check: 'M4 12l5 5L20 6',
      lock: 'M6 10h12a1 1 0 0 1 1 1v9H5v-9a1 1 0 0 1 1-1Zm2 0V7a4 4 0 1 1 8 0v3m-4 4v2',
      unlock: 'M5 10h14v10H5zM8 10V7a4 4 0 1 1 8 0m-4 7v2',
      swap: 'M3 7h17l-4-4m5 14H4l4 4',
      compare: 'M3 4h7v16H3zM14 4h7v16h-7z',
      plus: 'M12 4v16M4 12h16',
      send: 'M12 20V4m-7 7 7-7 7 7',
      download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
      next: 'M4 12h16m-6-6 6 6-6 6',
      talk: 'M6 17H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-8l-5 4zM8 9h8m-8 4h5',
      grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
      detail: 'M3 4h18v16H3zM16 4v16M16 10h5M16 15h5',
      zoom: 'M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6',
      down: 'm6 9 6 6 6-6',
      sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
      moon: 'M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z',
      more: 'M5 12h.01M12 12h.01M19 12h.01',
      prev: 'm15 6-6 6 6 6',
      following: 'm9 6 6 6-6 6',
    };
    return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeWidth: name === 'more' ? 3.4 : 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }, h('path', { d: paths[name] }));
  }
  const word = (icon, text) => h('span', { className: 'ps-word' }, icon && glyph(icon), text);
  const action = (text, fn, props) => button(text, fn, { className: 'ps-link', ...props });
  const clip = (text, className = 'ps-clip') => h('span', { className, title: text }, text);
  const small = text => h('span', { className: 'ps-note' }, text);
  const heading = text => h('h1', { className: 'ps-title' }, text);
  const deskLabel = desk === 'dark' ? say('切换为浅色', 'Use light background') : say('切换为深色', 'Use dark background');
  const deskButton = button(glyph(desk === 'dark' ? 'sun' : 'moon', 17),
    () => setDesk(desk === 'dark' ? 'light' : 'dark'),
    { className: 'ps-link pr-tone', title: deskLabel, 'aria-label': deskLabel });
  function frame(id, css, overlay, click, sequence = source) {
    const item = byId.get(id);
    if (!item) return null;
    const props = { className: 'ps-frame ' + css, 'data-thumbnail': id };
    if (click === false) return h('span', props, thumbnailView(item), overlay);
    return h('button', { ...props, type: 'button', 'aria-label': t('preview') + ' · ' + label(id),
      onClick: click || (() => open([id], { sequence })) }, thumbnailView(item), overlay);
  }
  function ribbon(ids, order = all) {
    return h('div', { className: 'ps-strip' }, ids.map(id => h('div', { key: id }, frame(id, 'ps-mini', null, null, order))));
  }
  function links(id) {
    const used = selectedIn(tasks, id).filter(({ task }) => !task.direct);
    if (!used.length) return null;
    return h('div', { className: 'ps-links' }, used.map(({ task: owner, confirmed, current }) =>
      action((confirmed ? '✓ ' : '') + owner.name + ' ↗', () => {
        close();
        openTask(owner, !current && owner.confirmedId);
      }, { key: owner.id, title: confirmed ? say('已确认使用这张照片', 'Confirmed in this task') : t('pending') })));
  }
  function taskEntry(target) {
    const v = taskVersion(target), done = v && v.id === target.confirmedId;
    const saved = !target.stale && !done && target.confirmedId && taskVersion(target, target.confirmedId);
    const running = sessions[target.id]?.busy === 'suggestTask';
    const status = target.stale ? say('原片有变化 · 只读', 'Files changed · Read only') :
      target.direct ? say('独立修图', 'Standalone edit') :
      running ? say('AI 正在选片…', 'Choosing…') : !v ? say('还没选片', 'No selection yet') :
      (done ? '✓ ' : '') + version(v) + ' ' + (done ? t('accepted') : say('试选中', 'draft'));
    const covers = target.stale ? [] : v ? v.items.slice(0, 3).map(item => item.assetId) : target.assetIds.slice(0, 3);
    return button(h('span', { className: 'ph-project-inner' },
      h('span', { className: 'ph-cover' }, covers.length ? covers.map(id =>
        h('span', { key: id }, frame(id, 'ph-film-photo', null, false))) : glyph('photos', 20)),
      row('phg-between', h('strong', { title: target.name }, target.name), glyph('following')),
      small([status, v && !target.direct && count(v.items.length), saved && version(saved) + say('可导出', ' available to export')].filter(Boolean).join(' · '))),
    () => openTask(target), { key: target.id, className: 'ph-project' });
  }
  function taskSelector() {
    return tasks.length > 1 ? h('select', { 'aria-label': say('切换任务', 'Switch project'), value: task.id, title: task.name,
      onChange: e => openTask(tasks.find(t => t.id === e.target.value)) }, tasks.map(item =>
      h('option', { key: item.id, value: item.id }, item.name))) : heading(task.name);
  }
  function navigation() {
    return h('nav', { className: 'ph-nav', 'aria-label': say('创作导航', 'Projects') },
      action(word('back', say('目录概览', 'Shoot overview')), () => go('home')),
      h('span', { className: 'ph-nav-title', title }, title),
      task && tasks.length > 1 && taskSelector(),
      deskButton,
      page !== 'library' && action(word('photos', t('all')), () => go('library')));
  }

  function viewerTools(id) {
    if (composing || panel === 'manual') {
      const at = picks.indexOf(id), locked = lockedIds.includes(id);
      const full = at < 0 && filled.length >= limit;
      return row('ps-viewer-tools ps-pick-view',
        h('span', { role: 'status' }, say('已选 ', 'Selected ') + filled.length + ' / ' + limit),
        button(locked ? say('已锁定', 'Locked') : at >= 0 ? say('移出这组', 'Remove from set') :
          full ? say('已选满', 'Set full') : say('选入这组', 'Add to set'), () => togglePick(id),
          { 'aria-pressed': at >= 0, disabled: pending || full || locked || !pool.includes(id), className: 'phg-primary' }));
    }
    if (!task || task.stale) return null;
    const index = chosen.indexOf(id);
    const editable = current && !panel ? editableSlots(task, slot) : [];
    return h('div', { className: 'ps-viewer-tools' },
      row('', h('strong', null, task.name),
        !source.includes(id) ? small(say('不在这个任务的选片范围内', 'Outside this task’s selection')) :
        current && !panel && index >= 0
          ? button(task.lockedIds.includes(id) ? say('解锁', 'Unlock') : say('锁定', 'Lock'),
            () => toggleLock(id), { disabled: pending })
          : current && !panel && editable.filter(i => slot == null || slot === i).map(i => button(say('替换', 'Replace ') + position(i), async () => {
            if (await replace(i, id)) close();
          }, { key: i, disabled: pending }))),
      current && !panel && index >= 0 && button(word('tune', say('修图', 'Edit')), () => { selectPick(index); close(); editPhoto(id); }, { disabled: pending }),
      error && h('p', { role: 'alert', className: 'phg-error' }, error));
  }
  function progress() {
    if (busy === 'askPhoto') return row('phg-between ps-progress',
      h('span', { role: 'status' }, say('正在分析照片…', 'Reviewing this photo…')),
      button(t('cancel'), () => inflight.current.get(page)?.abort()));
    if (busy === 'suggestTask') return row('phg-between ps-progress',
      h('span', { role: 'status' }, session.progress || say('正在选片…', 'Choosing photos…')),
      button(t('cancel'), () => inflight.current.get(page)?.abort()));
    if (error) return h('div', { role: 'alert', className: 'ps-feedback phg-error' }, error);
    if (session.notice) return h('div', { role: 'status', className: 'ps-feedback' }, session.notice);
    return null;
  }
  const composing = page === 'create' && !form.preselected;
  const pool = composing ? form.ids : source;
  const picks = manual ?? chosen;
  const limit = session.limit ?? (composing ? form.count : task?.count);
  const lockedIds = task?.lockedIds ?? [];
  const filled = picks.filter(Boolean);
  const update = ids => patch(page, { manual: ids, error: '' });
  function setFormFields(change) { setForm(prev => ({ ...prev, ...change })); }
  async function createSelection() {
    const ids = form.preselected ? form.ids : filled;
    if (pending || !form.name.trim() || !ids.length || (!form.preselected && ids.length !== limit)) return;
    // Save the first version and its complete replacement pool in one transaction.
    const created = await mutate(null, 'createTask', {
      name: form.name.trim(), goal: form.goal.trim(), count: ids.length, rawOnly: form.rawOnly,
      assetIds: form.ids, withImages: form.withImages, useSelection: true,
      ...(!form.preselected && { initialPicks: ids }),
    });
    if (!created) return;
    patch(created.id, { withImages: form.withImages, panel: '' });
    if (active.current === 'create') go(created.id);
  }
  function taskName() {
    return h('label', { className: 'ps-task-name' }, say('任务名称', 'Task name'),
      h('input', { value: form.name, maxLength: 80, disabled: pending,
        placeholder: say('例如，选两张照片发朋友圈', 'For example, two photos for a post'),
        onChange: e => setFormFields({ name: e.target.value }) }));
  }
  function newTaskScreen() {
    if (composing) return manualScreen();
    return h('section', { className: 'ps-form' },
      row('phg-between', heading(say('排好这组照片', 'Arrange your picks')),
        action(t('cancel'), () => go(form.from), { disabled: pending })),
      h('p', { className: 'ps-desc' }, say('已按点选顺序排列。用照片下方的箭头调整顺序，再保存这一版。', 'Use the arrows to adjust the order, then save this version.')),
      h('div', { className: 'ps-fields' }, taskName(), orderStrip(form.ids, ids => setFormFields({ ids }), [])),
      progress(),
      row('ps-actions', button(say('保存这一版', 'Save version'), createSelection,
        { className: 'phg-primary', disabled: !form.name.trim() || pending })));
  }
  function togglePick(id) {
    if (pending || !pool.includes(id) || lockedIds.includes(id)) return;
    const pos = picks.indexOf(id);
    const next = [...picks];
    if (pos >= 0) next[pos] = null;
    else if (filled.length < limit) {
      const hole = next.indexOf(null);
      next[hole < 0 ? next.length : hole] = id;
    } else return;
    update(next);
  }
  function manualScreen() {
    function resize(limit) {
      if (picks.slice(limit).some(id => lockedIds.includes(id))) {
        patch(page, { error: say('减少数量会移除已锁定的位置，请先解锁。', 'Unlock the last picks before reducing the count.') });
      } else patch(page, { limit, manual: picks.slice(0, limit), error: '' });
    }
    function option(id, windowed = false) {
      const at = picks.indexOf(id), locked = lockedIds.includes(id);
      return h('figure', { key: id, onContextMenu: e => photoMenu(e, id, { sequence: pool }) },
        h('button', { type: 'button', className: 'ps-frame ps-option', 'data-thumbnail': windowed ? undefined : id, 'aria-pressed': at >= 0,
          'aria-label': label(id), onClick: () => togglePick(id), disabled: pending || locked || (at < 0 && filled.length === limit) },
          thumbnailView(byId.get(id)), at >= 0 && h('span', { className: 'ps-badge ps-change' }, locked ? glyph('lock', 13) : null, position(at))),
        h('figcaption', null, action(clip(label(id)), () => open([id], { sequence: pool }), { title: t('preview'), 'aria-label': t('preview') + ' · ' + label(id) })));
    }

    const changed = composing || limit !== task.count || picks.some((id, i) => id !== chosen[i]);
    const sorting = session.sorting ?? !!current;
    const max = Math.min(MAX_SELECTION, pool.length);
    return h('section', { className: 'ps-manual' },
      row('phg-between', heading(composing ? newLabel : task.name),
        composing ? action(t('cancel'), () => go(form.from), { disabled: pending }) :
          action(say('返回任务', 'Back to task'), () => show(), { disabled: pending })),
      composing ? row('ps-manual-meta', taskName(),
        h('details', null, h('summary', null, say('选片要求（可选）', 'Brief (optional)')),
          h('textarea', { 'aria-label': say('选片要求', 'Brief'), value: form.goal, maxLength: 1000, rows: 2,
            disabled: pending, onChange: e => setFormFields({ goal: e.target.value }) }))) :
        task.goal && h('p', { className: 'ps-desc' }, task.goal),
      h('div', { className: 'ps-manual-bar' },
      row('phg-between',
        row('', h('strong', null, say('已选 ', 'Selected '), filled.length + ' / ' + limit),
          h('select', { value: limit, disabled: pending, 'aria-label': say('选片数量', 'Selection size'), onChange: e => resize(+e.target.value) },
            Array.from({ length: max }, (_, i) => h('option', { key: i, value: i + 1 }, count(i + 1)))),
          action(sorting ? say('收起排序', 'Hide order') : say('调整顺序', 'Reorder'), () => patch(page, { sorting: !sorting }),
            { disabled: pending || (!sorting && filled.length < 2), 'aria-expanded': sorting })),
        row('', action(lockedIds.length ? say('清空未锁定的选择', 'Clear unlocked picks') : say('清空选择', 'Clear picks'),
          () => update(picks.map(id => lockedIds.includes(id) ? id : null)), { disabled: pending || filled.length <= lockedIds.length }),
          button(say('保存这一版', 'Save version'), composing ? createSelection : () => savePicks(picks),
            { className: 'phg-primary', disabled: pending || filled.length !== limit || !changed || (composing && !form.name.trim()) }))),
      sorting && filled.length > 0 && orderStrip(picks, update, lockedIds)),
      h('p', { className: 'pp-prompt-note', role: 'status' }, composing && !form.name.trim() ? say('请填写任务名称。', 'Name this project.') :
        filled.length < limit ? say('再选 ' + count(limit - filled.length) + '。点照片选入，点文件名看大图。', 'Choose ' + count(limit - filled.length) + ' more. Click a photo to pick it or its name to preview.') :
        !changed ? say('已是当前顺序。可以换片、调顺序或返回任务。', 'Already in this order. Change a pick, reorder or go back.') :
          say('检查顺序，保存这一版后再确认。', 'Check the order. Save this version to review before confirming.')),
      progress(),
      canWindowGallery(pool.length)
        ? h(WindowedGallery, { pickerIds: pool, renderCard: option, retain: retainCard })
        : h('div', { className: 'ps-picker' }, pool.map(id => option(id))));
  }
  function orderStrip(picks, update, locked) {
    const movable = picks.map((id, i) => id && !locked.includes(id) ? i : -1).filter(i => i >= 0);
    const filled = picks.filter(Boolean);
    return h('ol', { className: 'pp-order', 'aria-label': say('入选顺序', 'Pick order') }, picks.map((id, i) => id &&
      h('li', { key: id }, frame(id, 'pp-mini', h('span', { className: 'ps-index' }, i + 1), null, filled),
        locked.includes(id) ? word('lock', say('已锁定', 'Locked')) :
          row('', ...[-1, 1].map(direction => {
            const earlier = direction < 0;
            const target = movable[movable.indexOf(i) + direction];
            return button(glyph(earlier ? 'back' : 'next', 14), () => {
              const next = [...picks];
              [next[i], next[target]] = [next[target], next[i]];
              update(next);
            }, { key: direction, disabled: pending || target == null,
              'aria-label': (earlier ? say('前移', 'Move earlier ') : say('后移', 'Move later ')) + position(i) });
          })))));
  }
  function versionInfo(v, showScope = true) {
    if (v.source !== 'ai') return null;
    if (task.reviewId && v === task.versions[0]) return small(say('来自以前的 AI 建议', 'Earlier AI suggestion'));
    if (!showScope) return v.usedPreference ? small(say('已参考选片偏好', 'Preferences used')) : null;
    const sent = !v.withImages && !v.inspected ? say('仅查看照片信息', 'Metadata only')
      : !v.inspected ? say('沿用已有分析，未发送图片', 'Used existing descriptions without sending images')
      : say('发送了 ' + v.inspected + ' 张缩略图', 'Sent ' + v.inspected + ' thumbnails');
    const details = small([assistant.coverage?.(v.coverage), v.model, v.usedPreference && say('已参考偏好', 'Preferences used'),
      !v.coverage && v.rangeCount && v.slot != null && say('本轮范围 ', 'Scope ') + count(v.rangeCount), sent].filter(Boolean).join(' · '));
    const local = v.coverage?.semantic;
    if (!local || task.stale) return details;
    const inspect = (ids, name) => ids?.length > 0 && action(name + ' · ' + count(ids.length),
      () => open([ids[0]], { sequence: ids }), { className: 'ps-link' });
    return h('div', { className: 'ps-sem-summary' }, details,
      row('', inspect(local.candidates, say('查看初选候选', 'First pass')),
        inspect(local.detail, say('查看复核照片', 'Detailed pass'))));
  }
  function exchange(note) {
    return h('section', { key: note.id, className: 'ps-question' },
      h('p', { className: 'ps-ask' }, note.request),
      h('div', { className: 'ps-reply' }, h('strong', null, 'AI'), h('p', null, note.summary)),
      versionInfo(note));
  }
  function recordScreen() {
    return h('section', null, row('phg-between', heading(timelineLabel), action(say('返回选片', 'Back to picks'), () => show())),
      h('p', { className: 'ps-desc' }, task.name, ' · ', say('共 ' + task.versions.length + ' 个版本', task.versions.length + ' versions')),
      task.stale && h('p', { className: 'phg-warn' }, say('原片有变化，已保存的版本仅供查阅。', 'Source changed. Saved versions are read only.')),
      [...task.versions].reverse().map(v => {
        const parent = taskVersion(task, v.parentId);
        return h('article', { key: v.id, className: 'ps-record' },
          row('phg-between', h('strong', null, version(v), v === current && say(' · 当前', ' · Current'),
            v === approved ? ' · ✓ ' + t('accepted') : v.confirmedAt ? say(' · 曾确认', ' · Previously confirmed') : ''),
            v.createdAt && small(new Date(v.createdAt).toLocaleString(zh ? 'zh-CN' : 'en'))),
          row('', small(sourceName(v)), parent && small(say('基于', 'From ') + version(parent)), versionInfo(v)),
          v.request && h('p', { className: 'ps-ask' }, v.request),
          v.summary && h('p', null, v.summary),
          !task.stale && ribbon(v.items.map(item => item.assetId), v.items.map(item => item.assetId)),
          h('details', { open: task.stale || undefined },
            h('summary', null, say('照片与理由', 'Files and reasons')),
            h('ol', null, v.items.map(item => h('li', { key: item.assetId }, item.name, item.reason && ' · ' + item.reason)))),
          v.discussion?.map(exchange),
          !task.stale && v === approved && v !== current &&
            action(word('download', say('导出已确认的', 'Export confirmed ') + version(v)), () => show('output')),
          !task.stale && (v === current
            ? action(say('继续选片', 'Keep selecting'), () => show())
            : action(word('compare', say('和', 'Compare with ') + version(current) + say('对比', '')), () => show('compare', v.id))));
      }));
  }
  function compareScreen(other) {
    const versions = [other, current];
    const changed = Array.from({ length: Math.max(chosen.length, other.items.length) }, (_, i) => i)
      .filter(i => other.items[i]?.assetId !== chosen[i]);
    const positions = changed.length ? changed : chosen.map((_, i) => i);
    const blocked = !matchesLocks(task, other.items);
    return h('section', null,
      row('phg-between', heading(say('对比两个版本', 'Compare versions')), action(timelineLabel, () => show('history'))),
      h('p', { className: 'ps-desc' }, !changed.length ? say('两版照片和顺序相同。', 'Identical photos and order.') :
        say('只显示有变化的照片，共 ' + count(changed.length) + '。', 'Only changed positions are shown.')),
      h('div', { className: 'ps-comparison' },
        versions.map(v => h('h2', { key: 'head-' + v.id }, version(v), v === current && say(' · 当前', ' · Current'),
          v === approved && ' · ✓ ' + t('accepted'))),
        positions.flatMap(i => versions.map(v => {
          const item = v.items[i], key = v.id + '-' + i;
          if (!item) return h('figure', { key },
            h('div', { className: 'ps-missing' }, small(say('这版没有', 'No ') + position(i))));
          return h('figure', { key }, frame(item.assetId, 'ps-hero', h('span', { className: 'ps-badge' }, position(i)),
            null, v.items.map(photo => photo.assetId)),
            h('figcaption', null, label(item.assetId), item.reason && h('p', null, small(item.reason))));
        })),
        versions.map(v => h('span', { key: 'brief-' + v.id, className: 'ps-note' }, v.request || sourceName(v)))),
      blocked && h('p', { className: 'phg-warn' }, say('这一版会改变已锁定的照片。请先回到选片页解锁。', 'Unlock conflicting picks before switching.')),
      progress(),
      row('phg-between ps-actions ps-compare-actions',
        button(say('切换到', 'Switch to ') + version(other), () => mutate(task, 'selectTaskVersion', { versionId: other.id },
          { panel: '', comparing: null, slot: null, pinIds: [], manual: null }), { disabled: pending || blocked }),
        button(say('继续用', 'Continue with ') + version(current), () => show(), { className: 'phg-primary' })));
  }

  function selectPick(i, inspect = !!session.inspect) {
    if (!chosen[i]) return;
    patch(page, { pick: i, inspect, comparePhoto: null });
  }
  function pickKeys(e, i) {
    const delta = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (delta) {
      e.preventDefault();
      const next = i + delta;
      if (!chosen[next]) return;
      selectPick(next);
      root.current?.querySelector('[data-pick="' + next + '"]')?.focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      selectPick(i, true);
    } else if (e.key === 'Escape' && session.inspect) {
      e.preventDefault();
      selectPick(i, false);
    }
  }
  function pickImage(id, detail = false) {
    const entry = task.photoEdits?.[id], item = byId.get(id);
    if (entry?.saved || (detail && item.hasPreview)) {
      return h(OutputThumbnail, { pictures: pictures.current, task, scanId: data.scanId, versionId: current.id,
        engine: entry?.savedEngine ?? 'quick', assetId: id, alt: label(id), say, detail });
    }
    return thumbnailView(item);
  }
  function pickMenuFor(event, id) {
    const saved = task.photoEdits?.[id];
    photoMenu(event, id, { sequence: chosen,
      edited: saved?.saved && (signal => outputRequest(pictures.current, {
        method: 'savedThumbnail', detail: true, taskId: task.id, revision: task.revision,
        versionId: current.id, scanId: data.scanId, assetId: id, engine: saved.savedEngine ?? 'quick',
      }, signal)) });
  }
  function tile(item, i) {
    const id = item.assetId;
    const before = taskVersion(task, current.parentId);
    const changed = before && before.items[i]?.assetId !== id;
    const status = [
      task.lockedIds.includes(id) && say('已锁定', 'Locked'),
      liked.includes(id) && say('喜欢', 'Liked'),
      task.photoEdits?.[id]?.saved && say('已修', 'Edited'),
      changed && (before.items[i] ? say('已更换', 'Replaced') : say('新增', 'Added')),
    ].filter(Boolean);
    return h('button', { type: 'button', key: id, className: 'pr-print',
      style: { '--photo-ratio': galleryRatio(byId.get(id), demo) },
      'data-pick': i, 'data-thumbnail': task.photoEdits?.[id]?.saved ? undefined : id,
      onContextMenu: e => pickMenuFor(e, id),
      'aria-pressed': i === index, 'aria-label': [position(i), label(id), ...status].join(' · '),
      onClick: () => selectPick(i), onDoubleClick: () => selectPick(i, true),
      onKeyDown: e => pickKeys(e, i) },
      h('span', { className: 'pr-image' }, pickImage(id)),
      h('span', { className: 'pr-caption' },
        h('span', { className: 'pr-number' }, String(i + 1).padStart(2, '0')), clip(label(id)),
        status.length > 0 && h('span', { className: 'pr-flags', title: status.join(' · ') },
          task.lockedIds.includes(id) && glyph('lock', 14),
          liked.includes(id) && glyph('heart', 14),
          task.photoEdits?.[id]?.saved && say('已修', 'Edited'),
          changed && !task.photoEdits?.[id]?.saved && say(before.items[i] ? '已换' : '新增', before.items[i] ? 'Changed' : 'New'))));
  }
  function sheet() {
    const inspect = !!session.inspect;
    return h('div', { className: inspect ? 'pr-inspector' : 'pr-grid',
      'data-count': Math.min(5, chosen.length), 'data-square': demo || undefined },
      inspect && h('div', { className: 'pr-enlarge', onContextMenu: e => pickMenuFor(e, activeId) },
        pickImage(activeId, true),
        button(glyph('zoom'), () => open([activeId], { sequence: chosen }),
          { className: 'pr-full', title: say('查看原片', 'View source'), 'aria-label': say('查看原片', 'View source') })),
      h('div', { className: 'pr-prints', role: 'group', 'aria-label': say('入选照片', 'Picks') }, current.items.map(tile)));
  }
  function pickTools() {
    const id = activeId, favorite = liked.includes(id);
    const lock = held ? say('解锁', 'Unlock') : say('锁定', 'Lock');
    const heart = favorite ? say('取消喜欢', 'Unlike') : say('喜欢', 'Like');
    const entry = current.items[index], filename = byId.get(id).name;
    const hasInfo = entry.reason || current.summary || current.request || task.goal || current.source === 'ai';
    const tools = row('pr-tools',
        row('pr-target',
          button(glyph('prev'), () => selectPick(index - 1),
            { 'aria-label': say('上一张', 'Previous photo'), disabled: !index }),
          h('span', { className: 'pr-counter', 'aria-live': 'polite', title: filename },
            h('b', null, String(index + 1).padStart(2, '0')), ' / ', String(chosen.length).padStart(2, '0')),
          button(glyph('following'), () => selectPick(index + 1),
            { 'aria-label': say('下一张', 'Next photo'), disabled: index + 1 === chosen.length })),
        row('pr-local',
          button(glyph('heart', 17), () => toggleLike(id), { className: 'pr-heart', disabled: pending,
            'aria-pressed': favorite, 'aria-label': heart + ' · ' + label(id), title: heart + say(' · 供下次选片参考', ' · preference for the next round') }),
          button(word(held ? 'lock' : 'unlock', lock), () => toggleLock(id),
            { disabled: pending, 'aria-label': lock + ' · ' + label(id), 'aria-pressed': held,
              title: say('锁定照片及其位置', 'Keep this photo in this position') }),
          button(word('swap', say('换一张', 'Replace')), () => pickSlot(index, false),
            { disabled: pending || held || !spare.length, 'aria-label': say('换一张 · ', 'Replace · ') + label(id),
              title: held ? say('解锁后可换片', 'Unlock to replace') : !spare.length ? say('没有其他备选照片', 'No alternatives') : undefined }),
          button(word('tune', say('修图', 'Edit')), () => editPhoto(id), { disabled: pending,
            'aria-label': say('修第 ' + (index + 1) + ' 张', 'Edit photo ' + (index + 1)) }),
          !session.inspect && action(glyph('zoom'), () => open([id], { sequence: chosen }),
            { title: say('查看原片', 'View source'), 'aria-label': say('查看原片 · ', 'View source · ') + label(id) })),
        row('pr-context',
          hasInfo && button(entry.reason || current.summary ? say('选片理由', 'Rationale') : say('选片要求', 'Brief'), () => patch(page, { reasoning: !session.reasoning, refine: false }),
            { 'aria-expanded': !!session.reasoning }),
          button(word('talk', assistant.missing ? say('AI 设置', 'AI settings') : say('继续讨论', 'Discuss')),
            () => patch(page, { refine: !session.refine, reasoning: false, mode: session.mode === 'ask' ? 'ask' : '', comparePhoto: null }),
            { 'aria-expanded': !!session.refine, disabled: pending })));
    return h('div', { className: 'pr-controls' },
      h('div', { className: 'pr-drawer' },
      hasInfo && session.reasoning && h('section', { className: 'pr-reasons', 'aria-live': 'polite' },
        entry.reason && h('p', null, h('b', null, position(index)), entry.reason),
        current.summary && h('p', null, current.summary),
        (current.request || task.goal) && h('p', { className: 'ps-note' }, current.request || task.goal),
        versionInfo(current)),
      discussion()), tools);
  }

  function pickSlot(i, similar) {
    patch(page, { slot: i, similar, matches: null, fullRange: false, mode: '', pinIds: [], error: '', notice: '' });
  }
  useEffect(() => {
    const id = chosen[slot];
    if (slot == null || !session.similar || !id || session.matches) return;
    const controller = new AbortController();
    matching.current = controller;
    const signal = controller.signal;
    callHost({ method: 'similarPhotos', scanId: data.scanId, assetId: id, assetIds: source, excludeIds: chosen,
      strategy: typeof session.similar === 'string' ? session.similar : undefined }, signal)
      .then(matches => { if (!signal.aborted) patch(page, { matches }); })
      .catch(reason => { if (!signal.aborted) patch(page, { matches: { assetIds: [], compared: 0 }, error: reason.message }); });
    return () => controller.abort();
  }, [page, slot, session.similar, session.matches, current?.id]);

  function alternatives() {
    const id = chosen[slot], { similar, matches } = session;
    const options = similar ? matches?.assetIds ?? [] : spare;
    const showSimilar = byId.get(id)?.hasPreview && spare.some(key => byId.get(key)?.hasPreview);
    const select = say('换成', 'Use ');
    return h('section', { className: 'ps-replace' },
      row('phg-between', action(word('back', say('返回选片', 'Back to picks')), () => show()),
        small(say('替换第 ' + (slot + 1) + ' 张 · 另存为新版', 'Replace photo ' + (slot + 1) + ' · New version'))),
      h('div', { className: 'ps-pairing' },
        h('figure', { className: 'ps-reference' },
          frame(id, 'ps-hero', h('span', { className: 'ps-badge' }, position(slot)), null, chosen),
          h('figcaption', null, h('strong', null, label(id)), h('p', { className: 'ps-reason' }, current.items[slot].reason))),
        h('div', { className: 'ps-options' },
          row('phg-tabs', showSimilar && action(say('相似照片', 'Similar'), () => pickSlot(slot, assistant.semanticReady ? 'similar' : true),
            { 'aria-pressed': similar === true || similar === 'similar', disabled: pending }),
            showSimilar && assistant.semanticReady && ['burst', 'different'].map(key => action(
              key === 'burst' ? say('同组连拍', 'Same burst') : say('不同场景', 'Different scenes'),
              () => pickSlot(slot, key), { key, 'aria-pressed': similar === key, disabled: pending })),
            action(say('全部备选', 'All alternatives') + ' · ' + spare.length, () => pickSlot(slot, false), { 'aria-pressed': !similar, disabled: pending })),
          h('p', { className: 'ps-note', role: 'status' }, similar
            ? !matches ? say('正在本机比较照片…', 'Comparing photos locally…') :
              !options.length ? say('没有符合条件的照片，请查看全部备选。', 'No matches. Try all alternatives.') :
              matches.strategy === 'burst' ? say('按拍摄时间和相机找出同一组连拍。', 'Same burst by time and camera.') :
              matches.strategy === 'different' ? say('优先显示与本版画面差异大的照片。', 'Least similar to the current set.') :
              matches.strategy === 'similar' ? say('本地语义比较 ' + matches.compared + ' 张，按画面相似度排列。', 'Compared ' + matches.compared + ' locally by scene.') :
              say('本地比较了附近 ' + matches.compared + ' 张照片，按色彩和构图相似度排列。', 'Compared ' + matches.compared + ' nearby photos locally by color and composition.')
            : null),
          h('div', { className: 'ps-alternatives' }, options.map(key => h('figure', { key },
            frame(key, 'ps-option', null, null, options),
            h('figcaption', null, clip(label(key)), action(say('换成这张', 'Use this'), () => replace(slot, key),
              { disabled: pending, 'aria-label': select + label(key) }))))))));
  }

  function manifest() {
    const format = session.format || (rawPurpose() ? 'raw' : 'names');
    const files = selectionManifest(task, byId, demo ? null : data.path, format);
    const names = session.paths ? files.paths : files.names;
    function download() {
      const url = URL.createObjectURL(new Blob(['\uFEFF', files.csv], { type: 'text/csv;charset=utf-8' }));
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = 'Picks-' + task.name.slice(0, 60).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') + '-v' + approved.number + '.csv';
        link.click();
      } finally { setTimeout(() => URL.revokeObjectURL(url), 30000); }
    }
    async function copy() {
      const field = root.current?.querySelector('.ps-file-list');
      try {
        await navigator.clipboard.writeText(names);
        patch(page, { copied: true });
      } catch {
        field?.focus();
        field?.select();
        patch(page, { copied: 'manual' });
      }
    }
    return h('section', { className: 'ps-manifest' },
      row('phg-between', heading(say('已确认的原片清单', 'Confirmed source files')),
        action(word('back', say('返回选片', 'Back to picks')), () => show())),
      h('p', { className: 'ps-desc' }, task.name, ' · ', version(approved), ' · ', count(approved.items.length)),
      ribbon(approved.items.map(item => item.assetId), approved.items.map(item => item.assetId)),
      small(say('这里只列原文件名。要带走修好的照片，请打开整组预览。', 'Source filenames only. Use Preview set to export edited photos.')),
      row('ps-actions', h('select', { 'aria-label': say('导出文件类型', 'File type'), value: format,
        onChange: e => patch(page, { format: e.target.value, copied: false }) },
        h('option', { value: 'names' }, say('全部关联文件', 'All linked files')),
        h('option', { value: 'raw' }, say('仅 RAW', 'RAW only')),
        h('option', { value: 'jpeg' }, say('仅 JPEG', 'JPEG only'))),
        !demo && photoCheckbox(say('复制时包含完整路径', 'Include paths when copying'), !!session.paths,
          paths => patch(page, { paths, copied: false }), false, { className: 'ps-toggle' }),
        small(count(files.count) + ' / ' + count(approved.items.length))),
      files.count < approved.items.length && h('p', { className: 'phg-warn' },
        say('另有 ' + (approved.items.length - files.count) + ' 张没有 ' + format.toUpperCase() + '，已从清单中略过。',
          (approved.items.length - files.count) + ' photos with no ' + format.toUpperCase() + ' omitted.')),
      h('textarea', { className: 'ps-file-list', value: names, readOnly: true, spellCheck: false, rows: Math.min(18, approved.items.length + 1),
        'aria-label': say('文件名', 'Filenames') }),
      row('', button(word('copy', session.paths ? say('复制路径', 'Copy paths') : say('复制文件名', 'Copy filenames')), copy, { className: 'phg-primary', disabled: !files.count }),
        button(say('导出 CSV 清单', 'Export CSV'), download, { disabled: !files.count, title: say('按确认顺序导出文件名、时间和相机，不含目录路径', 'Filenames, dates and cameras without paths') }),
        action(word('download', say('整组预览与导出', 'Preview and export')), () => show('output')),
        session.copied && h('span', { role: 'status' }, session.copied === 'manual'
          ? say('文件名已选中，按 Ctrl+C 或 ⌘C 复制。', 'Names selected. Press Ctrl+C or ⌘C to copy.')
          : say('已复制', 'Copied'))));
  }
  function discussion() {
    if (current && slot == null && !session.refine) return progress();
    if (assistant.missing && !session.draft && !pending && !error) {
      return h('section', { className: 'ps-conversation pp-local' }, progress(),
        assistant.controls({ ids: scopeIds, checked: sendImages, setChecked: withImages => patch(page, { withImages }),
          direct: false, setDirect: direct => patch(page, { direct }), mode: method, request: '', disabled: pending }));
    }
    const draft = session.draft ?? '';
    const frozen = !editableSlots(task).length;
    const prompt = say('告诉 AI 你想怎么选', 'Tell AI what you want');
    const placeholder = question ? session.mode === 'ask' ? say('只讨论这组照片，不改选', 'Ask without changing the picks') :
      say('问问这组照片，或说「换掉第二张」', 'Ask about this set or say “replace this one”') :
      !current ? say('补充选片要求，或直接按任务目标选片', 'Add details or use the task brief') :
      slot != null ? say('可以告诉 AI 想换成什么样的照片', 'Describe a replacement') :
      !spare.length || chosen.length === 1 ? say('这张怎么修？', 'How could I edit this photo?') :
      fromCurrent ? say('例如，从这版里选出最有故事的三张', 'For example, pick three that tell a story') :
      task.lockedIds.length ? say('已锁定的照片会保留，其他照片想怎么换？', 'Locked photos stay put. What should change?') :
      say('例如，换一张更自然的，或问「这张怎么修？」', 'Replace this pick or ask how to edit it.');
    const mode = question ? 'ask' : fromCurrent ? 'current' : 'all';
    const swap = slot != null && !question;
    return h('section', { className: 'ps-conversation', 'aria-label': say('和 AI 一起选片', 'Select with AI') },
      progress(),
      current?.discussion?.length > 0 && session.refine && exchange(current.discussion.at(-1)),
      frozen && !question && row('phg-between ps-locked', small(say('所有照片都已锁定，可继续提问或解锁后换片。', 'All photos locked. Ask a question or unlock to edit.')),
        button(say('全部解锁', 'Unlock all'), () => locks([]), { disabled: pending })),
      slot != null && assistant.semanticReady && !pending && row('phg-tabs ps-swap-intents',
        ...[say('表情更自然', 'More natural expression'), say('环境更开阔', 'Wide shot'), say('背景更干净', 'Cleaner background'),
          say('换个场景', 'Different scene')].map(reason => action(reason, () => patch(page, {
            draft: say('只换第 ' + (slot + 1) + ' 张，', 'Replace photo ' + (slot + 1) + ', ') + reason,
            mode: 'all', error: '', notice: '',
          }), { key: reason, disabled: pending }))),
      h('form', { className: 'ps-prompt', onSubmit: submitDraft },
        h('div', { className: 'ps-input' },
          h('input', { 'aria-label': prompt, placeholder, maxLength: 4000, value: draft, disabled: pending, autoFocus: !!session.refine,
            onKeyDown: event => { if (event.key === 'Enter' && event.nativeEvent?.isComposing) event.preventDefault(); },
            onChange: e => patch(page, { draft: e.target.value, notice: '', error: '' }) }),
          h('button', { type: 'submit', className: 'phg-primary',
            disabled: assistant.missing || pending || !!typed.choosePhoto || lockedTarget || (!!current && !draft.trim() && !swap) || (frozen && !question) },
            word('send', focused ? say('问 AI', 'Ask AI') : typed.choosePhoto ? say('请选一张', 'Pick a photo') : question ? say('提问', 'Ask') : replaceSlot != null ? say('换第 ' + (replaceSlot + 1) + ' 张', 'Replace #' + (replaceSlot + 1)) :
              current ? say('再选一版', 'New version') : say('让 AI 先选一组', 'Start with AI')))),
        lockedTarget && !frozen && small(say('这张照片已锁定，请先解锁。', 'Unlock this photo before replacing it.')),
        focused ? row('pe-target', frame(focused, 'ps-mini', null, false), h('strong', null, position(photoIndex)),
          clip(label(focused)), small(say('只看这张，不换片', 'Only this photo. No replacement.'))) :
        typed.choosePhoto ? row('pe-targets', small(say('想修哪一张？', 'Which photo?')), chosen.map((id, i) =>
          button(position(i), () => editPhoto(id, draft), { key: id, disabled: pending }))) :
        row('phg-between ps-mode-row',
          row('ps-ranges',
          !question && assistant.reviewControl(method, canReview, pending, reviewMode => patch(page, { reviewMode })),
          current && h('select', { className: 'ps-mode', 'aria-label': say('本轮 AI 范围', 'AI scope'), value: mode, disabled: pending,
            onChange: e => patch(page, { mode: e.target.value, error: '' }) },
            h('option', { value: 'all' }, replaceSlot != null ? say('只换', 'Replace only ') + position(replaceSlot) : say('从任务范围选', 'Full task') + ' · ' + count(source.length)),
            slot == null && h('option', { value: 'current' }, say('只从本版选', 'Current version') + ' · ' + count(chosen.length)),
            h('option', { value: 'ask' }, say('只问 AI，不换片', 'Ask without changing picks'))))),
        canCompare && row('ps-prior',
          frame(chosen[compareIndex], 'ps-mini', null, false), frame(alternate, 'ps-mini', null, false),
          photoCheckbox(say('同时参考上一版的', 'Include the previous ') + position(compareIndex), !!comparePrevious,
            checked => patch(page, { comparePhoto: checked ? alternate : null }), pending)),
        method !== 'full' && fastRange.length < source.length && row('ps-mode-row',
          photoCheckbox(say('从全部备选中换', 'Search the full task'), !!session.fullRange,
            fullRange => patch(page, { fullRange }), pending, { className: 'ps-toggle' }),
          small(session.fullRange ? say('全部备选', 'Full range') + ' · ' + count(source.length) :
            localSearch ? say('本机检索 ' + count(source.length) + '，本版另加最多 24 张备选', 'Search ' + count(source.length) + ' locally. Current picks plus up to 24 alternatives.') :
            say('本版作参照，另看 ' + count(fastRange.length - chosen.length) + '备选', 'Current picks plus ' + count(fastRange.length - chosen.length)))),
        focused ? focusControl(focused) : !typed.choosePhoto && assistant.controls({ ids: scopeIds, checked: sendImages, localSearch, setChecked: withImages => patch(page, { withImages }),
          direct: !!session.direct, setDirect: direct => patch(page, { direct }), mode: method, request: draft, disabled: pending })));
  }
  function rawPurpose() {
    return task.rawOnly;
  }
  function pickMenu(ref) {
    const more = say('更多选片操作', 'More selection actions');
    const entries = [
      ref && { id: 'compare', icon: glyph('compare'), label: say('对比', 'Compare ') + version(ref), run: () => show('compare', ref.id) },
      approved && !rawPurpose() && { id: 'files', icon: glyph('list'), label: say('原片清单', 'Source files'), disabled: pending, run: () => show('files') },
      { id: 'library', icon: glyph('photos'), label: t('all'), run: () => go('library') },
    ].filter(Boolean);
    if (typeof primitives !== 'undefined' && primitives.Menu) {
      return h(SelectionMenu, { key: task.id, label: more, icon: glyph('more', 18), entries });
    }
    return h('details', { className: 'pr-menu',
      onBlur: e => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; },
      onKeyDown: e => {
        if (e.key !== 'Escape') return;
        e.currentTarget.open = false;
        e.currentTarget.querySelector('summary').focus();
      } },
      h('summary', { 'aria-label': more, title: more }, glyph('more', 18)),
      h('div', { className: 'pr-menu-items', onClick: e => {
        if (e.target.closest('button')) e.currentTarget.parentElement.open = false;
      } },
        entries.map(entry => action(h('span', { className: 'ps-word' }, entry.icon, entry.label), entry.run,
          { key: entry.id, disabled: entry.disabled }))));
  }
  function workspace() {
    if (panel === 'history' || task.stale) return recordScreen();
    if (panel === 'photo' && chosen.includes(session.editId)) return retouch(session.editId);
    if (panel === 'files' && approved) return manifest();
    if (panel === 'output' && approved) return h(OutputScreen, {
      key: task.id + '/' + task.revision, task, version: approved, scanId: data.scanId, artVersion, byId,
      pictures: pictures.current, frame, say, word, label, deskButton, feedback: progress(),
      sources: session.outputSources ?? {}, setSources: outputSources => patch(page, { outputSources }),
      goBack: () => show(), files: () => show('files'), edit: id => editPhoto(id),
      another: () => { show(); go('home'); },
    });
    const other = taskVersion(task, comparing);
    if (panel === 'compare' && current && other && current !== other) return compareScreen(other);
    if (panel === 'manual') return manualScreen();
    const done = current && current === approved;
    const previous = taskVersion(task, current?.parentId);
    const ref = !done && approved ? approved : previous;
    const editing = slot != null;
    const exportLabel = say('预览并导出', 'Preview and export');
    return h('section', { className: 'ps-work' },
      h('header', { className: 'pr-header' },
        row('pr-path',
          action(word('back', clip(title)), () => go('home'), { title: say('目录概览', 'Shoot overview'), 'aria-label': say('目录概览', 'Shoot overview') }),
          h('span', { 'aria-hidden': true }, '/'),
          taskSelector()),
        current && !editing && row('pr-views', ...[false, true].map(inspect =>
          button(word(inspect ? 'detail' : 'grid', inspect ? say('单张', 'Single') : say('整组', 'Grid')),
            () => selectPick(index, inspect), { key: String(inspect), 'aria-pressed': !!session.inspect === inspect }))),
        row('pr-group', deskButton,
          current && action(word('time', version(current) + (done ? '' : say(' 试选中', ' draft'))), () => show('history'),
            { title: timelineLabel, 'aria-label': timelineLabel }),
          !editing && current && action(say('编辑选片', 'Edit picks'),
            () => patch(page, { manual: chosen, limit: task.count, panel: 'manual', slot: null, pinIds: [] }), { disabled: pending }),
          !editing && current && pickMenu(ref),
          done && !editing && h('span', { className: 'pr-confirmed', title: say('已确认', 'Confirmed') }, word('check', say('已确认', 'Confirmed'))),
          !editing && done && action(exportLabel, () => show('output'),
            { disabled: pending, className: done && !rawPurpose() ? 'phg-primary' : 'ps-link' }),
          !editing && done && rawPurpose() && button(say('取 RAW 清单', 'RAW files'), () => show('files'),
            { className: 'phg-primary', disabled: pending }),
          !editing && current && !done && button(say('确认 ' + count(chosen.length), 'Confirm ' + count(chosen.length)), () =>
            mutate(task, 'confirmTask', { versionId: current.id }, { refine: false, reasoning: false }),
            { className: 'phg-primary', disabled: pending }),
          !current && button(newLabel, () => patch(page, { panel: 'manual', manual: [] }),
            { className: 'phg-primary', disabled: pending }))),
      editing ? h('div', { className: 'pr-alternatives' }, alternatives(), discussion()) :
        current ? h('div', { className: 'pr-board' },
          sheet(), pickTools()) :
          h('div', { className: 'pr-empty' }, h('p', null, task.goal), ribbon(source.slice(0,8), source), discussion()));
  }
  function render(library, summary, state) {
    if (page === 'loading') return h('p', { className: 'ps-loading', role: 'status' }, t('loading'));
    const content = page === 'home' ? projectHome({
      state, album, title, tasks, taskEntry, frame, go, begin, pickSingle, assistant, data, say, count, word,
    }) : page === 'create' ? newTaskScreen() : task ? workspace() :
      library(
        row('phg-between ps-library-top', h('div', { className: 'ps-library-title' },
          h('h1', null, action(word('back', clip(title)), () => go('home'),
            { title: say('目录概览', 'Shoot overview'), 'aria-label': say('目录概览', 'Shoot overview') }),
            h('span', { 'aria-hidden': true }, '/'), h('span', null, t('all'))),
          h('p', { className: 'ps-note', 'aria-live': 'polite' }, summary,
            data.truncated && h('span', { title: t('sampleLimit') }, ' · ',
              say('识别到 ' + data.supportedCount + ' 个文件，已载入前 ' + data.catalog.files.length + ' 个',
                'Loaded the first ' + data.catalog.files.length + ' of ' + data.supportedCount + ' supported files')))), deskButton),
        pickingSingle && row('phg-between pp-single-mode',
          h('strong', null, word('tune', say('点一张照片，直接开始修图', 'Click a photo to edit it'))),
          action(say('取消', 'Cancel'), () => setPickingSingle(false))));
    const viewing = page !== 'home';
    return h('div', { className: 'ps-shell', 'data-desk': viewing ? desk : undefined }, page !== 'home' && page !== 'library' &&
      (task?.stale || (!task || (panel && panel !== 'photo' && panel !== 'output'))) && navigation(),
      h('section', { className: 'ps-main', key: page },
        loadError && h('div', { className: 'phg-row ps-feedback ' + (loadError.outdated ? 'phg-warn' : 'phg-error'), role: 'alert' },
          loadError.message, !loadError.outdated && button(t('retry'), () => reload(lifetime.current.signal, true))),
        content));
  }
  return {
    render, links, viewerTools, singleAction, deskButton, pickForEdit: pickingSingle && page === 'library' ? singlePhoto : null,
    gallery,
    galleryToggle: savedEdits.size > 0 && button(showOriginals ? say('显示已修', 'Show edits') : say('显示原图', 'Show originals'),
      () => setShowOriginals(value => !value), { 'aria-pressed': showOriginals,
        title: say('切换图库中独立修图的显示效果，不改变文件', 'Switch between originals and saved standalone edits') }),
    loading: page === 'loading', home: page === 'home',
    keepSelection: selected.length > 1 && selected.length <= MAX_SELECTION && galleryIds.length === selected.length ?
      button(say('直接用这 ' + count(selected.length), 'Keep ' + count(selected.length)), () =>
        begin({ offered: selected, brief: '', rawOnly: false, withImages: false }, true), { className: 'phg-primary', disabled: creating || !!loadError }) : null,
    receiveTask, openById: id => { if (tasks.some(item => item.id === id)) go(id); },
    hasReviewTask: id => tasks.some(item => item.reviewId === id),
    canCreate: !!galleryIds.length && !loadError, fromGallery,
    selectionAction: () => button(word('plus', selected.length > 1 ? say('从中再挑', 'Narrow down') : say('用所选照片创作', 'Create with selection')), fromGallery,
      { disabled: !!loadError || creating || !galleryIds.length, className: 'phg-quiet' }),
    viewKey: [page, panel, slot, session.inspect, session.refine, session.similar, session.matches?.assetIds?.join(','), comparing, pickingSingle, showOriginals,
      canCompare ? alternate : '', focused, session.sorting,
      composing || panel === 'manual' ? manual?.join(',') : form.preselected && page === 'create' ? form.ids.join(',') : '', revisionKey].join(':'),
  };
}
