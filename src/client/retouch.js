// Keep the latest exact image while a newer version is pending. Only a
// completed host render can become the baseline for the next interaction.
function EditFrame({ base, art, tone, frameKey, retry, report, comparison, hold, live, rendering, onRender, switching }) {
  const canvas = useRef(null), source = useRef(null), exact = useRef(null);
  const animation = useRef(null), latest = useRef(null);
  const requestKey = art ? frameKey : 'jpeg';
  latest.current = { frameKey, tone, report, live, hold };

  function paint(img, edge) {
    const el = canvas.current;
    const scale = edge ? Math.min(1, edge / Math.max(img.naturalWidth, img.naturalHeight)) : 1;
    el.width = Math.max(1, Math.round(img.naturalWidth * scale));
    el.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = el.getContext('2d', { willReadFrequently: !comparison });
    ctx.drawImage(img, 0, 0, el.width, el.height);
    return ctx;
  }
  function drawQuick(values) {
    const pixels = source.current;
    const output = new ImageData(pixels.data.slice(), pixels.width, pixels.height);
    adjustPixels(output.data, 4, values);
    canvas.current.getContext('2d').putImageData(output, 0, 0);
  }

  useEffect(() => () => {
    if (animation.current !== null) cancelAnimationFrame(animation.current);
    animation.current = source.current = exact.current = null;
  }, []);

  // One paint at most per display refresh. Reuse both buffers while moving
  // between sliders. Saving waits for the exact ART preview.
  useEffect(() => {
    if (!art || !live || !exact.current || animation.current !== null) return;
    animation.current = requestAnimationFrame(() => {
      animation.current = null;
      const anchor = exact.current;
      if (!canvas.current || !anchor || !latest.current.live || latest.current.frameKey === anchor.info.key) return;
      if (!source.current) {
        const ctx = paint(anchor.img, LIVE_EDGE);
        const { width, height } = canvas.current;
        source.current = { ctx, draw: makeLivePreview(anchor.tone),
          input: ctx.getImageData(0, 0, width, height), output: ctx.createImageData(width, height) };
      }
      const { draw, ctx, input, output } = source.current;
      draw(input.data, output.data, latest.current.tone);
      ctx.putImageData(output, 0, 0);
    });
  }, [frameKey, live]);

  useEffect(() => {
    if (art && exact.current?.info.key === requestKey) {
      // Clicking without changing, undoing or dragging back to the start
      // should neither render again nor leave proxy pixels on screen.
      if (source.current) {
        paint(exact.current.img);
        source.current = null;
      }
      latest.current.report(exact.current.info);
      return;
    }
    if (hold) return;
    const controller = new AbortController(), signal = controller.signal;
    const stale = () => signal.aborted || !canvas.current ||
      (art && (latest.current.hold || latest.current.frameKey !== requestKey));
    const timer = setTimeout(async () => {
      try {
        const reply = await runPhotoRender(rendering, signal, async () => {
          if (stale()) return;
          if (live) onRender?.(requestKey);
          return callHost({ ...base, settings: tone }, signal);
        });
        if (stale()) return;
        const img = new Image();
        img.src = reply.dataUrl;
        await img.decode();
        if (stale()) return;
        const ctx = paint(img);
        const el = canvas.current;
        const info = { key: art ? frameKey : latest.current.frameKey, ratio: el.width / el.height,
          ms: reply.elapsedMs, cached: reply.cached, trial: reply.advice?.trial, nearLimit: reply.advice?.rgbPeak99 >= 250 };
        if (!art) {
          source.current = ctx.getImageData(0, 0, el.width, el.height);
          drawQuick(latest.current.tone);
        } else if (!comparison) {
          source.current = null;
          exact.current = { img, tone, info };
        }
        latest.current.report(info);
      } catch (e) {
        if (!stale()) latest.current.report({ key: art ? frameKey : latest.current.frameKey, error: e.message });
      }
    }, live ? ART_SETTLE_MS : switching && art && !retry ? PHOTO_SWITCH_MS : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [base.scanId, base.assetId, requestKey, retry, hold]);
  useEffect(() => {
    if (art || !source.current) return;
    const frame = requestAnimationFrame(() => {
      if (!canvas.current || !source.current) return;
      drawQuick(tone);
      report({ key: frameKey, ratio: canvas.current.width / canvas.current.height });
    });
    return () => cancelAnimationFrame(frame);
  }, [frameKey]);
  return h('canvas', { ref: canvas, className: comparison ? 'pe-under' : '', 'aria-hidden': true });
}

function EditPreferenceButton({ editing, say, word, disabled }) {
  const dialog = useRef(null);
  const [draft, setDraft] = useState(null), [saving, setSaving] = useState(false), [error, setError] = useState('');
  const blank = { enabled: true, presets: [], note: '' };
  const title = say('修图偏好', 'Edit preferences');
  const open = () => {
    const saved = editing.profile;
    setDraft(saved?.presets?.length || saved?.note ? saved : blank);
    setError('');
    dialog.current.showModal();
  };
  const content = draft && (draft.presets.length > 0 || !!draft.note.trim());
  async function save() {
    setSaving(true);
    setError('');
    try {
      await editing.save({ ...draft, enabled: content && draft.enabled, note: draft.note.trim() });
      dialog.current?.close();
    } catch (e) { setError(e.message); }
    finally { setSaving(false); }
  }
  return h('div', { className: 'pe-pref-control' },
    button(word(editing.preference ? 'check' : 'tune', title), open, {
      'aria-label': title, 'aria-haspopup': 'dialog', 'data-enabled': !!editing.preference, disabled,
      title: editing.preference || say('设置跨照片、跨任务使用的修图风格', 'Set a reusable editing style') }),
    h('dialog', { ref: dialog, className: 'pe-pref-dialog', 'aria-label': title,
      onCancel: e => { if (saving) e.preventDefault(); } },
      draft && h('div', { className: 'pe-pref-content' },
        h('h2', null, title),
        h('p', { className: 'ps-note' }, say('保存在本机，所有照片和任务共用。启用后，AI 修图会参考这些偏好，优先满足你当次的要求。',
          'Saved on this device across photos and tasks. Only editing requests include this text. Your current instructions take priority.')),
        h('div', { className: 'pe-pref-list' }, editing.presets.map(([id, label]) => {
          const checked = draft.presets.includes(id);
          const change = next => setDraft({ ...draft, presets: next ? [...draft.presets, id] : draft.presets.filter(item => item !== id) });
          return photoCheckbox(label, checked, change, saving, { key: id });
        })),
        h('label', { className: 'pe-pref-note' }, say('其他偏好', 'Other preferences'),
          h('textarea', { rows: 3, maxLength: 480, value: draft.note, disabled: saving,
            placeholder: say('例如，保留松下机内色彩，避免过重的 HDR 感。', 'For example, keep natural colors and avoid heavy HDR.'),
            onChange: e => setDraft({ ...draft, note: e.target.value }) })),
        toggleControl(say('自动用于以后的 AI 修图', 'Use for future AI edits'), draft.enabled,
          enabled => setDraft({ ...draft, enabled }), saving, 'pe-pref-enabled'),
        !editing.writable && h('p', { className: 'phg-error' }, say('本机设置暂不可用。', 'Local settings unavailable.')),
        error && h('p', { role: 'alert', className: 'phg-error' }, error),
        row('pe-pref-footer',
          button(say('清空', 'Clear'), () => setDraft(blank), { className: 'ps-link', disabled: !content || saving }),
          button(t('cancel'), () => dialog.current.close(), { disabled: saving }),
          button(saving ? say('保存中…', 'Saving…') : !content && (editing.profile?.presets?.length || editing.profile?.note) ?
            say('确认清除', 'Confirm clear') : say('保存偏好', 'Save preferences'), save, {
            className: 'phg-primary', disabled: saving || !editing.writable || (!content && !editing.profile?.presets?.length && !editing.profile?.note) })))));
}

// Only fixed links to official installers. Opening a link is a deliberate user
// action; detection does not contact GitHub or run an installer.
function artInstaller(target) {
  const releases = 'https://github.com/artraweditor/ART/releases/download/';
  switch (target) {
    case 'win32-x64': return { name: 'Windows x64', url: releases + '1.26.12/ART_1.26.12_Win64.exe' };
    case 'win32-arm64': return { name: 'Windows ARM64', url: releases + '1.26.12/ART_1.26.12_Windows_arm64.exe' };
    case 'darwin-arm64': return { name: 'Mac · Apple Silicon', mac: true, url: releases + '1.26.12/ART-1.26.12_macOS-15.8_arm64.dmg' };
    case 'darwin-x64': return { name: 'Mac · Intel', mac: true, url: releases + '1.26.11/ART-1.26.11_macOS-15.7_x64.dmg' };
    default: return { name: '', url: 'https://artraweditor.github.io/Downloads.html' };
  }
}

// Resize the layout directly, without re-rendering the editor or asking ART
// to develop the image again. The last width survives switching photographs.
function EditorSeparator({ panelWidth, say }) {
  const handle = useRef(null), drag = useRef(null), frame = useRef(null);
  const min = 320;
  const limit = width => Math.min(860, width - 361);
  function describe() {
    const node = handle.current;
    if (!node?.offsetWidth) return;
    const pane = node.nextElementSibling.offsetWidth;
    node.setAttribute('aria-valuemin', min);
    node.setAttribute('aria-valuemax', limit(node.parentElement.clientWidth));
    node.setAttribute('aria-valuenow', pane);
    node.setAttribute('aria-valuetext', say('修图面板宽 ' + pane + ' 像素', 'Editing panel width ' + pane + ' pixels'));
  }
  useEffect(() => {
    if (!handle.current) return;
    describe();
    const observer = new ResizeObserver(describe);
    observer.observe(handle.current.parentElement);
    observer.observe(handle.current.nextElementSibling);
    return () => {
      observer.disconnect();
      if (frame.current != null) cancelAnimationFrame(frame.current);
    };
  }, []);
  function resize(value, max) {
    const grid = handle.current.parentElement;
    panelWidth.current = value == null ? null : Math.round(Math.max(min, Math.min(max, value)));
    if (value == null) grid.style.removeProperty('--pe-panel-width');
    else grid.style.setProperty('--pe-panel-width', panelWidth.current + 'px');
  }
  function finish(event, cancel = false) {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    drag.current = null;
    if (frame.current != null) cancelAnimationFrame(frame.current);
    frame.current = null;
    if (cancel) resize(start.previous, start.max);
    else if (start.moved) resize(start.width + start.x - event.clientX, start.max);
    const node = event.currentTarget;
    delete node.dataset.dragging;
    if (node.hasPointerCapture(start.id)) node.releasePointerCapture(start.id);
  }
  return h('div', { className: 'pe-resize', ref: handle, role: 'separator', tabIndex: 0,
    'aria-orientation': 'vertical', 'aria-label': say('调整修图面板宽度', 'Resize editing panel'),
    title: say('左右拖动调整面板宽度，双击恢复默认', 'Drag to resize. Double-click to reset.'),
    onPointerDown: event => {
      if (event.button !== 0 || drag.current) return;
      const node = event.currentTarget;
      node.setPointerCapture(event.pointerId);
      drag.current = { id: event.pointerId, x: event.clientX, width: node.nextElementSibling.offsetWidth,
        previous: panelWidth.current, max: limit(node.parentElement.clientWidth) };
      node.dataset.dragging = 'true';
    },
    onPointerMove: event => {
      const start = drag.current;
      if (!start || start.id !== event.pointerId) return;
      start.moved = true;
      start.next = start.width + start.x - event.clientX;
      if (frame.current == null) frame.current = requestAnimationFrame(() => {
        frame.current = null;
        if (drag.current === start) resize(start.next, start.max);
      });
    },
    onPointerUp: event => finish(event), onPointerCancel: event => finish(event, true),
    onLostPointerCapture: event => finish(event, true),
    onDoubleClick: () => resize(null),
    onKeyDown: event => {
      if (drag.current || event.ctrlKey || event.metaKey || event.altKey) return;
      const node = event.currentTarget, width = node.nextElementSibling.offsetWidth;
      const step = event.shiftKey ? 40 : 10, max = limit(node.parentElement.clientWidth);
      const keys = { ArrowLeft: width + step, ArrowRight: width - step, Home: min, End: max, Enter: null };
      if (!Object.hasOwn(keys, event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      resize(keys[event.key], max);
    },
  });
}

function PhotoEditor({ data, task, version, item, position, title, draft, strength = 'natural', values, askPhoto, save, sequence, rendering, originalThumbnail, switching, panelWidth,
  patch, back, backLabel, pending, feedback, controls, missing, say, word, deskButton, artVersion, engine, before,
  guided, allowed, busy, planAction, cancelPlan, paused, editing, input, camera,
  artTarget, hideArtHelp, setHideArtHelp, refreshArt }) {
  const inspector = useRef(null), sourceDrafts = useRef(new Map());
  const hasConversation = guided || draft || busy === 'askPhoto' || task.photoEdits?.[item.assetId]?.messages?.length;
  const id = item.assetId, art = usesArt(engine);
  const raw = data.scanId !== 'sample' && hasRaw(item);
  const available = item.hasPreview || (art && raw);
  const [chosenTool, setTools] = useState(hasConversation ? 'chat' : 'manual');
  const tools = !available && chosenTool === 'manual' ? 'chat' : chosenTool;
  const [updated, setUpdated] = useState('');
  const [renderKey, setRenderKey] = useState('');
  const [trial, setTrial] = useState(null);
  const [zoom, setZoom] = useState(null);
  const [frame, setFrame] = useState({}), [reference, setReference] = useState({});
  const [retry, setRetry] = useState(0);
  const split = useRef(50), comparisonSlider = useRef(null);
  function setSplit(value) {
    split.current = value;
    const input = comparisonSlider.current;
    if (!input) return;
    input.value = value;
    input.parentElement.style.setProperty('--pe-position', value / 100);
  }
  const [compare, setCompare] = useState(''), [problem, setProblem] = useState('');
  const [pinned, setPinned] = useState(null);
  const [returnEdit, setReturnEdit] = useState(null);
  const leave = useRef(null);
  const editor = useRef(null);
  const [destination, setDestination] = useState(null);
  const [exporting, setExporting] = useState(false);
  const life = useRef(null), slider = useRef(null);
  // Keep transient slider input local to this editor, not the whole gallery.
  // The last exact values remain the single undo point for the entire burst.
  const [manual, setManual] = useState(null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (tools !== 'manual') { slider.current = null; setDragging(false); }
  }, [tools]);
  const release = () => { slider.current = null; setDragging(false); };
  const referenceChoice = useRef(null);
  const embedded = item.previewSource === 'rw2-embedded';
  const entry = task.photoEdits?.[id] ?? {};
  const notes = entry.messages ?? [];
  const last = notes.at(-1);
  const same = (a, b) => JSON.stringify(photoSettings(a)) === JSON.stringify(photoSettings(b));
  const timeline = useMemo(() => [...(entry.manual ?? []), ...(entry.messages ?? [])]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [entry.messages, entry.manual]);
  const edits = useMemo(() => timeline.filter(note => note.adjustments), [timeline]);
  const committedEdit = edits.findLastIndex(note => (note.engine ?? 'quick') === engine &&
    same(note.adjustments, values) && same(note.before, before));
  const currentEdit = manual ? -1 : committedEdit;
  const trialActive = art && !manual && trial?.engine === engine && same(trial.adjustments, values) && same(trial.before, before);
  const dirty = !!manual || !same(entry.saved, values) || (entry.saved && (entry.savedEngine ?? 'quick') !== engine);
  const needsArt = raw && !artVersion;
  const showArtHelp = needsArt && (!hideArtHelp || !item.hasPreview);
  const base = { method: 'photoEditImage', taskId: task.id, versionId: version.id, assetId: id,
    scanId: data.scanId, revision: task.revision, engine };
  const changed = !same(before, values);
  const manualBase = edits[committedEdit]?.request && entry.manual?.findLast(edit =>
    edit.engine === engine && same(edit.adjustments, before));
  const references = [];
  if (changed && (manualBase || !same(before, {}))) references.push(['before',
    manualBase ? say('手调版', 'Your edit') : say('本轮之前', 'Before this edit')]);
  if (!same(values, {}) && !(manualBase && same(before, {}))) references.push(['original', say('初始效果', 'Original')]);
  if (camera && art) references.push(['camera', say('机内 JPEG', 'Camera JPEG')]);
  if (compare === 'pinned' && pinned) references.push(['pinned', pinned.label]);
  const preferred = referenceChoice.current ?? (manualBase ? 'before' : camera && art ? 'camera' : 'before');
  const defaultReference = references.find(([id]) => id === preferred)?.[0] ?? references[0]?.[0];
  const [referenceId, previousName] = references.find(([id]) => id === compare) ?? references[0] ?? [];
  const previous = referenceId === 'pinned' ? pinned.tone : referenceId === 'before' ? before : photoSettings();
  const referenceBase = referenceId === 'camera' ? { ...base, engine: 'quick', cameraReference: true } : base;
  const tone = manual ?? values;
  const key = engine + JSON.stringify(tone), previousKey = referenceBase.engine + JSON.stringify(previous);
  const failed = frame.key === key && frame.error;
  const ready = available && !manual && frame.key === key && !failed;
  useEffect(() => {
    if (!updated) return;
    if (key !== updated || !ready) { setUpdated(''); return; }
    const timer = setTimeout(() => setUpdated(''), 1600);
    return () => clearTimeout(timer);
  }, [updated, key, ready]);
  function receiveFrame(result) {
    if (result.key !== key) return;
    setFrame({ ...result, engine });
    if (manual) setRenderKey('');
    if (manual && !result.error) {
      setReturnEdit(null);
      // The last render becomes the new undo target, but it must not
      // replace the photo the user is already comparing against.
      if (compare && referenceId === 'before') {
        setPinned({ tone: previous, label: manualBase ? previousName : say('手调前的参照', 'Earlier reference') });
        setCompare('pinned');
      }
      patch({ photoTone: manual, photoBefore: values, error: '', notice: '' });
      setUpdated(result.key);
      setManual(null);
    }
  }
  const comparing = !!(compare && (ready || manual) && referenceId);
  const showSplit = comparing && !failed && reference.key === previousKey && !reference.error;
  const comparingBusy = comparing && !showSplit && !reference.error;
  const currentPlan = (entry.plan?.engine ?? 'art') === engine ? entry.plan : null;
  const flow = useEditPlan({ paused, plan: currentPlan, assetId: id, version, revision: task.revision, values, guided,
    allowed, ready: ready && !comparingBusy, failed, pending, busy, planAction, cancelPlan, say, same });
  const disabled = pending || exporting || flow.locked;
  const hiddenDraft = returnEdit?.unsaved && !dirty;
  const confirmedSet = sequence && version.id === task.confirmedId;
  async function previewSet() {
    if (!confirmedSet || disabled || hiddenDraft || (dirty && !ready)) return;
    if (dirty && !await save()) return;
    back(true);
  }
  const next = sequence?.ids[sequence.index + 1];
  useEffect(() => {
    if (sequence) editor.current?.focus({ preventScroll: true });
  }, [id]);
  function move(target) {
    if (disabled || target === id || (target && !sequence?.ids.includes(target))) return;
    if (dirty || hiddenDraft) {
      setDestination(target);
      leave.current.showModal();
    } else if (target) sequence.move(target);
    else back();
  }
  async function saveAndGo(target) {
    if (disabled || !dirty || !ready) return;
    const updated = await save();
    if (!updated) return;
    setReturnEdit(null);
    if (target) await sequence.move(target, updated);
    else if (target === null) back();
  }
  function editKeys(event) {
    if (event.defaultPrevented || event.nativeEvent?.isComposing || event.altKey ||
        event.target.closest('dialog,textarea,select,[contenteditable=true],input:not([type=range])')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (!event.repeat && (!event.shiftKey || next)) void saveAndGo(event.shiftKey ? next : undefined);
      return;
    }
    if (!sequence || event.ctrlKey || event.metaKey || event.shiftKey || event.target.closest('input')) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const target = sequence.ids[sequence.index + (event.key === 'ArrowLeft' ? -1 : 1)];
      if (target && !event.repeat) move(target);
    }
  }
  const canRun = !!(allowed && !missing && !disabled && ready && !comparingBusy);
  const planReady = guided && flow.aligned && !draft.trim();
  const emphasizeExport = guided && flow.active?.state === 'done' && !draft.trim() && currentEdit >= 0;
  const lastSeen = useRef(last?.id);
  useEffect(() => {
    if (last && last.id !== lastSeen.current) {
      // A question sent from the selection toolbar can open this editor
      // while the response is in flight. Reveal text-only answers too.
      setTools('chat');
      if (last.adjustments) {
        setReturnEdit(null);
        setCompare(last.planId ? 'before' : preferred);
        setSplit(50);
      }
    }
    lastSeen.current = last?.id;
  }, [last?.id]);
  const synced = task.lastSync?.ids.includes(id);
  const currentName = manual ? say('手动调整', 'Manual edit') : trialActive ? say('去灰增透', 'Tone trial') :
    synced && !dirty && same(entry.savedBefore, before) ? say('同步后', 'After sync') :
    currentEdit >= 0 ? (edits[currentEdit].request ? say('AI 调整', 'AI') : say('手动调整', 'Manual')) +
      say(' · 第 ' + (currentEdit + 1) + ' 版', ' · Edit ' + (currentEdit + 1)) :
    !same(values, {}) ? say('手动调整', 'Manual edit') : say('初始效果', 'Original');
  const previewState = manual && (dragging || renderKey !== key) ? 'live' : !ready ? 'working' :
    comparingBusy ? 'reference' : updated === key ? 'done' : '';
  const statusText = {
    live: say('快速预览', 'Quick preview'),
    working: art ? say('正在生成高清预览…', 'Preparing detailed preview…') : t('loading'),
    reference: say('正在加载参照图…', 'Loading reference…'),
    done: say('高清预览已更新', 'Preview updated'),
  }[previewState];
  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    return () => controller.abort();
  }, [id, data.scanId]);

  async function exportCopy() {
    if (!ready || disabled || comparingBusy) return;
    setExporting(true);
    setProblem('');
    const { signal } = life.current;
    try {
      const result = await runPhotoRender(rendering, signal, () =>
        callHost({ ...base, revision: task.revision, exportCopy: true, settings: values }, signal));
      if (signal.aborted) return;
      const link = document.createElement('a');
      const urls = new Map();
      const url = photoUrl({ urls }, id, result.dataUrl);
      try {
        link.download = item.name.replace(/\.[^.]+$/, '') + '-edited.jpg';
        link.href = url;
        link.click();
      } finally { setTimeout(() => URL.revokeObjectURL(url), 30000); }
    } catch (error) { if (!signal.aborted) setProblem(error.message); }
    finally { if (!signal.aborted) setExporting(false); }
  }
  const set = (tone, prior = values, target = engine) => {
    setManual(null);
    setReturnEdit(null);
    if (art && dragging) release();
    if (camera && target !== engine) sourceDrafts.current.set(engine, { values, before });
    setProblem('');
    patch({ photoTone: photoSettings(tone), photoBefore: photoSettings(prior), engine: target, notice: '', error: '',
      ...(target !== engine && { editSource: 'text', guided: false }) });
  };
  // Keep edits in memory while comparing different starting looks. A
  // strongly adjusted neutral version should not be applied to the JPEG.
  function switchSource(target) {
    setCompare('');
    if (!camera) return set(values, before, target);
    const draft = sourceDrafts.current.get(target);
    const saved = entry.savedEngine === target;
    set(draft?.values ?? (saved ? entry.saved : {}), draft?.before ?? (saved ? entry.savedBefore : {}), target);
  }
  function toggle(mode) {
    setReference({});
    if (!compare || !mode) setSplit(50);
    setCompare(mode);
  }
  function tryClear() {
    if (!frame.trial || !ready || disabled || comparingBusy || trialActive) return;
    setTrial({ engine, before: values, prior: before, adjustments: frame.trial });
    set(frame.trial);
    setCompare('before');
    setSplit(50);
  }
  function undoEdit() {
    if (manual) { setManual(null); release(); return; }
    if (returnEdit) {
      set(returnEdit.adjustments, returnEdit.before, returnEdit.engine);
    } else if (trialActive) {
      set(trial.before, trial.prior);
      setTrial(null);
    } else {
      const found = edits.findLast(edit => (edit.engine ?? 'quick') === engine && same(edit.adjustments, before));
      set(before, found?.before ?? {});
    }
    setCompare('');
  }
  const basis = {
    render: say('已看当前效果缩略图', 'Reviewed the current render'),
    original: say('看的是原图缩略图，未看当前效果', 'Original thumbnail only'),
    description: say('参考原图描述，未看当前效果', 'Original description only'),
    text: say('仅文字和参数，未看图', 'Text and settings only'),
  };
  const subtle = message => message.adjustments && message.before && PHOTO_CONTROLS.every(([key]) =>
    Math.abs(message.adjustments[key] - message.before[key]) <= (key === 'exposure' ? 0.1 : 8));
  const visiblePlan = guided && flow.active;
  const thread = timeline.filter(note => !visiblePlan || note.planId !== visiblePlan.id);
  const versionLabels = new Map(edits.map((edit, i) => [edit.id, say('第 ' + (i + 1) + ' 版', 'Edit ' + (i + 1))]));
  const applied = note => (note.engine ?? 'quick') === engine && same(note.adjustments, values);
  const unsavedTone = currentEdit < 0 && changed && dirty;
  function compareVersion(change) {
    // Browsing several versions is one reversible preview. Keep the starting
    // settings, including unsaved manual edits, until the user edits or saves.
    const origin = returnEdit ?? { adjustments: values, before, engine, unsaved: dirty };
    const target = artVersion ? change.engine ?? 'quick' : 'quick';
    set(change.adjustments, change.before ?? {}, target);
    if (origin.engine !== target || !same(origin.adjustments, change.adjustments) || !same(origin.before, change.before)) {
      setReturnEdit(origin);
    }
    setCompare('before');
    setSplit(50);
  }
  useEffect(() => {
    const content = inspector.current;
    if (!content) return;
    const el = [content, content.parentElement, content.querySelector('.pe-thread')]
      .find(node => node && node.scrollHeight > node.clientHeight && getComputedStyle(node).overflowY === 'auto') ?? content;
    if (tools !== 'chat') { el.scrollTop = 0; return; }
    const plan = el.querySelector('.pe-plan');
    // Keep the latest reply next to the composer. Never scroll the host
    // window or the preview, and leave the scroll position alone while typing.
    if (!plan) el.scrollTop = el.scrollHeight;
    else {
      const item = plan.querySelector('.pe-step[data-current="true"]');
      const target = flow.locked && item ? item : plan;
      el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top - 6;
    }
  }, [tools, guided, last?.id, flow.active?.id, flow.active?.index, flow.locked, engine, trialActive, timeline.length]);

  const canRestore = edit => !disabled && !manual && (!usesArt(edit.engine) || artVersion);
  const savedEdit = entry.saved && { engine: entry.savedEngine ?? 'quick', adjustments: entry.saved, before: entry.savedBefore };
  const savedIndex = savedEdit ? edits.findLastIndex(edit => savedEdit.engine === (edit.engine ?? 'quick') &&
    same(savedEdit.adjustments, edit.adjustments) && same(savedEdit.before, edit.before)) : -1;
  const versionTag = message => h('span', { className: 'pe-current' }, versionLabels.get(message.id),
    edits[currentEdit]?.id === message.id && say(' · 当前', ' · Current'));
  const turn = (message, i) => !message.request ?
    h('article', { className: 'pe-hand', key: message.id },
      row('phg-between', word('tune', say('手动调整', 'Manual edit')), versionTag(message)),
      editChanges(message, say)) :
    h('article', { className: 'pe-turn', key: message.id },
    (!message.planId || thread[i - 1]?.planId !== message.planId) &&
      h('p', { className: 'pe-user' }, message.request),
    h('div', { className: 'pe-answer' },
      row('pe-byline', h('strong', null, 'AI'),
        message.source && h('span', { className: 'ps-note' }, basis[message.source])),
      message.title && h('strong', null, message.title),
      h('p', null, message.summary),
      message.review && h('p', null, say('复查　', 'Review  '), message.review),
      message.unchanged && h('small', null, say('参数没有变化，保留当前版。', 'No change to settings. Kept this version.')),
      message.adjustments && row('pe-turn-links',
        versionTag(message),
        h('details', null, h('summary', null, say('参数变化', 'Changes')), editChanges(message, say))),
      message === last && message.adjustments && applied(message) && art && subtle(message) &&
        h('p', { className: 'ps-note' }, say('这次是微调。想拉开差别，下一轮可选「明显」。', 'A subtle change. Try Pronounced next.'))));
  const history = tools === 'history' && h('section', { className: 'pe-versions' },
    returnEdit && h('p', { className: 'ps-note' }, say('正在预览历史版本，可从照片下方返回。', 'Previewing a previous edit. Return below the image.')),
    !edits.length && h('p', { className: 'ps-note' },
      say('手动调整后，保存或交给 AI 时会保留这一版。', 'Manual edits are kept when saved or passed to AI.')),
    dirty && savedEdit && savedIndex < 0 && button(say('恢复已保存版', 'Revert to saved'),
      () => compareVersion(savedEdit), { disabled: !canRestore(savedEdit) }),
    edits.slice().reverse().map(edit => {
      const active = edits[currentEdit]?.id === edit.id;
      const saved = edits[savedIndex]?.id === edit.id;
      return h('article', { key: edit.id, 'data-active': active },
        row('phg-between', h('strong', null, versionLabels.get(edit.id),
          saved && synced ? say(' · 同步', ' · Sync') : edit.request ? say(' · AI', ' · AI') : say(' · 手动', ' · Manual'),
          active && say(' · 当前', ' · Current'), saved && say(' · 已保存', ' · Saved')),
          !active && button(saved ? say('恢复已保存版', 'Revert to saved') : say('预览这版', 'Preview'), () => compareVersion(edit),
            { className: 'pe-version-action', disabled: !canRestore(edit),
              title: say('在画布预览这一版，只有保存后才会替换已保存的效果。', 'Preview without replacing your saved edit.') })),
        (edit.title || edit.request) && h('p', null, edit.title || edit.request),
        editChanges(edit, say),
        edit.summary && h('details', null, h('summary', null, say('调整说明', 'Edit details')),
          h('p', null, edit.summary), edit.check && h('p', null, edit.check),
          edit.review && h('p', null, say('复查　', 'Review  '), edit.review), editRevision(edit.revision, say)));
    }));
  const trialNotice = trialActive && h('div', { className: 'pe-trial', role: 'status' },
    h('strong', null, say('本机试调 · 去灰增透', 'Local tone trial')),
    editChanges(trial, say),
    ready && frame.nearLimit && h('p', { className: 'ps-note' },
      say('部分颜色接近上限，建议放大检查亮部纹理。', 'Some colors are near clipping. Zoom in to check highlight texture.')));
  function slide(key, amount) {
    if (!art) {
      set({ ...values, [key]: amount }, slider.current ?? values);
      return;
    }
    setManual(previous => {
      const next = photoSettings({ ...(previous ?? values), [key]: amount });
      return same(next, values) ? null : next;
    });
  }
  const trialHint = failed ? say('请先重试预览', 'Retry preview first') :
    !ready || comparingBusy ? say('等待预览更新', 'Waiting for preview') :
    trialActive ? say('已应用，可撤销', 'Applied · undo available') :
    frame.trial === null ? say('试调参数与当前相同', 'No change to current settings') :
    !frame.trial ? say('当前预览不支持试调', 'Not available for this preview') :
    say('本机试调，不调用 AI', 'Local preview · no AI');
  function applyTone(source) {
    if (disabled || !ready || !source || same(values, source)) return;
    setTrial(null);
    set(source, values);
    setCompare('before');
    setSplit(50);
  }
  const sliders = tools === 'manual' && available && h('section', { className: 'pe-tones' },
    art && raw && button([
      h('span', { key: 'name' }, word(trialActive ? 'check' : 'contrast', say('去灰增透', 'Boost tones'))),
      h('small', { key: 'hint' }, trialHint),
    ], tryClear, { className: 'pe-boost', 'aria-label': say('去灰增透', 'Boost tones'), 'aria-description': trialHint,
      'data-applied': trialActive, disabled: !!(disabled || !ready || comparingBusy || !frame.trial || trialActive),
      title: ready && frame.trial && !trialActive ?
        say('根据当前画面的明暗和色彩试调，自动打开前后对比。', 'Try a local tone adjustment and compare the result.') : trialHint }),
    row('phg-between pe-adjust-head', h('strong', null, say('光线与色彩', 'Light and color')),
      button(word('reset', say('参数归零', 'Reset sliders')), () => { set({}); setCompare(''); },
        { disabled: disabled || same(tone, {}), title: say('仅将这六项参数设为零，保留当前显影方式。', 'Zero all six sliders without changing the starting look.') })),
    PHOTO_CONTROLS.map(([key, zh, en, limit, step]) => h('label', { key, 'data-control': key, 'data-set': tone[key] !== 0 },
      h('span', null, say(zh, en)),
      h('input', { type: 'range', min: -limit, max: limit, step, value: tone[key],
        style: { '--start': 50 + Math.min(0, tone[key]) / limit * 50 + '%',
          '--end': 50 + Math.max(0, tone[key]) / limit * 50 + '%' },
        disabled: disabled || (art && !manual && !ready) || (!art && !!failed),
        onPointerDown: e => {
          slider.current = values;
          e.target.setPointerCapture(e.pointerId);
          if (art) setDragging(true);
        },
        onKeyDown: e => {
          if (art && /^(Arrow(Left|Right|Up|Down)|Page(Up|Down)|Home|End)$/.test(e.key)) setDragging(true);
        },
        onKeyUp: release,
        onPointerUp: release, onPointerCancel: release, onLostPointerCapture: release, onBlur: release,
        'aria-label': say(zh, en), onChange: e => slide(key, Number(e.target.value)) }),
      h('output', null, (tone[key] > 0 ? '+' : '') + (key === 'exposure' ? tone[key].toFixed(2) + ' EV' : tone[key])))),
    sequence && row('pe-transfer',
      sequence.index > 0 && button(say('沿用上一张', 'Use previous'), () => applyTone(sequence.previous), {
        disabled: disabled || !ready || !sequence.previous || same(sequence.previous, values),
        title: sequence.previous ? say('预览上一张已保存的六项参数', 'Preview the previous saved settings') :
          say('上一张还没有保存调整', 'The previous photo has no saved edit') }),
      button(word('copy', say('复制调整', 'Copy edits')), () => sequence.copy(values), {
        disabled: disabled || !ready, title: say('仅在本版选片中复制六项参数，不复制照片', 'Copy settings within this set only') }),
      sequence.clipboard && sequence.clipboard.id !== id &&
        button(say('粘贴调整', 'Paste edits'), () => applyTone(sequence.clipboard.values), {
          disabled: disabled || !ready || same(sequence.clipboard.values, values),
          title: say('来自 ', 'From ') + sequence.label(sequence.clipboard.id) })),
    ready && trialNotice);
  const handoff = manual || unsavedTone;
  const promptBlocked = disabled || missing || (available && !ready);
  const supportsPlan = input?.options.some(([key]) => key === 'render');
  const preferenceButton = editing && h(EditPreferenceButton, { editing, say, word, disabled });
  const notice = guided ? allowed ?
    say('规划和每次复查各发 1 张当前效果缩略图。', 'One current thumbnail per planning or review call.') :
    say('先选「当前效果」才能生成和复查方案。', 'Choose Current edit to plan and review.') :
    input?.notice;
  const composer = h('form', { className: 'pe-prompt', onSubmit: event => {
    event.preventDefault();
    if (promptBlocked || (guided && !canRun)) return;
    setTools('chat');
    if (guided) {
      planAction('planPhoto', draft.trim() || say('自然地优化这张照片，保留原来的氛围。', 'Improve the image naturally and keep its mood.'));
    } else { setCompare(''); setTrial(null); askPhoto(draft.trim(), strength); }
  } },
    handoff && ready && h('small', { className: 'pe-handoff' },
      say('沿用当前参数，保留手调版', 'Keeps a copy of this manual edit')),
    h('textarea', {
      onKeyDown: e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent?.isComposing) {
        e.preventDefault(); e.currentTarget.form.requestSubmit();
      } }, rows: 2, value: draft, maxLength: 4000, disabled, 'aria-label': say('单张修图要求', 'Edit request'),
      placeholder: last || changed || manual ? say('例如，保持亮度，色调再暖一点', 'Keep the brightness but make it warmer') :
        say('告诉 AI 怎么调，比如提亮暗部', 'Tell AI what to adjust, e.g. lift shadows'),
      onChange: e => patch({ photoDraft: e.target.value, error: '', notice: '' }) }),
    row('phg-between pe-request-tools', controls(disabled), preferenceButton),
    row('phg-between pe-send', art ? row('pe-strength',
      h('select', { value: guided ? 'plan' : 'direct', disabled, 'aria-label': say('AI 修图方式', 'AI edit mode'),
        onChange: e => patch({ guided: e.target.value === 'plan', error: '', notice: '' }) },
        h('option', { value: 'direct' }, say('直接调整', 'Edit now')),
        h('option', { value: 'plan', disabled: !supportsPlan }, say('先看方案', 'Plan first'))),
      !guided && h('label', null, say('幅度', 'Strength'),
        h('select', { value: strength, disabled, title: say('调整幅度', 'Strength'), 'aria-label': say('调整幅度', 'Strength'), onChange: e => patch({ photoStrength: e.target.value }) },
          h('option', { value: 'natural' }, say('自然', 'Natural')),
          h('option', { value: 'strong' }, say('明显', 'Pronounced'))))) :
    h('span', { className: 'ps-note' }, say('只调整这张照片', 'Only this photo')),
      h('button', { type: 'submit', disabled: guided ? !canRun : promptBlocked,
        className: planReady || emphasizeExport ? 'phg-secondary' : 'phg-primary' },
        word(null, guided ? flow.active ? say('重新规划', 'Replan') : say('生成方案', 'Make plan') :
          draft.trim() ? say('让 AI 调整', 'Ask AI') : say('让 AI 试调', 'Try an edit')))));
  const splitView = !!(compare && referenceId);
  const comparisonLabel = say('对比对象', 'Compare with');
  const sceneBar = h('div', { className: 'pe-compare', 'data-split': splitView || undefined },
    splitView && h('label', { className: 'pe-reference',
      title: say('本轮之前是上一次的效果，初始效果是当前显影方式下的零调整版本。', 'Before uses the previous settings. Original uses this rendering mode with all controls at zero.') },
      h('span', null, comparisonLabel),
      references.length > 1 ? h('select', { value: referenceId, 'aria-label': comparisonLabel,
        disabled: !ready, onChange: e => { referenceChoice.current = e.target.value; toggle(e.target.value); } },
        references.map(([value, label]) => h('option', { key: value, value }, label))) : h('strong', null, previousName)),
    button(word('compare', splitView ? say('结束对比', 'End comparison') :
      defaultReference === 'camera' ? say('对比机内', 'Compare camera') : say('对比前后', 'Compare')),
      () => toggle(splitView ? '' : defaultReference),
      { className: 'pe-toggle', disabled: !splitView && (!ready || !referenceId), 'aria-pressed': splitView,
        title: splitView ? say('只显示当前效果', 'Show the current result only') :
          !referenceId ? say('调整照片后可对比前后', 'Make an adjustment to compare') :
          say('拖动分界线检查差异，不会改变照片。', 'Drag the divider to compare. This does not change the edit.') }),
    h('div', { className: 'pe-result', role: 'status' },
      splitView && h('span', null, say('右侧结果', 'Right result')),
      h('strong', null, currentName)));
  const scale = zoom ? 2.5 : 1;
  const left = h('div', { className: 'pe-left' },
    available && sceneBar,
    h('div', { className: 'pe-canvas', role: 'group', 'aria-label': title, 'aria-busy': !!(available && !ready && !failed || comparingBusy),
      onDoubleClick: event => {
        if (!ready) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const x = (event.clientX - rect.left) / rect.width;
        const y = (event.clientY - rect.top) / rect.height;
        const fitWidth = Math.min(rect.width, rect.height * frame.ratio);
        const fitHeight = Math.min(rect.height, rect.width / frame.ratio);
        if (!zoom && (Math.abs(x - .5) * rect.width > fitWidth / 2 || Math.abs(y - .5) * rect.height > fitHeight / 2)) return;
        setZoom(zoom ? null : { x, y });
      },
      style: {
        '--pe-position': split.current / 100, '--pe-ratio': frame.ratio || 1, '--pe-zoom': scale,
        '--pe-x': zoom?.x ?? .5, '--pe-origin': zoom ? (zoom.x * 100) + '% ' + (zoom.y * 100) + '%' : 'center',
      } },
      available && h(EditFrame, { key: engine, base, art, tone, frameKey: key, retry, report: receiveFrame,
        rendering, hold: art && dragging, live: !!manual, onRender: setRenderKey, switching: switching && !frame.key }),
      raw && art && item.hasPreview && originalThumbnail && !failed && !ready && frame.engine !== engine &&
        h('div', { className: 'pe-loading-thumbnail', 'aria-hidden': true }, originalThumbnail(),
          h('span', null, say('原片缩略图', 'Original thumbnail'))),
      comparing && h('div', { className: 'pe-cut', style: { visibility: showSplit ? 'visible' : 'hidden' } },
        h(EditFrame, { key: previousKey, base: referenceBase, art: usesArt(referenceBase.engine), tone: previous, frameKey: previousKey, retry,
          rendering, comparison: true, report: setReference })),
      !available ? (needsArt ? say('这张 RAW 没有可用的 JPEG 预览。安装 ART 后可直接显影。', 'No JPEG preview. Install ART to develop this RAW.') :
        say('没有可用的预览。仍可询问拍摄参数。', 'No preview available. You can still ask about camera settings.')) :
        failed || (comparing && reference.error) ? h('div', { role: 'alert', className: 'pe-failure' },
          h('p', null, failed || reference.error),
          button(say('重试', 'Retry'), () => { setFrame({}); setReference({}); setRetry(retry + 1); })) :
        h('span', { role: 'status', className: 'pe-tag', 'data-state': previewState, 'aria-atomic': true },
          previewState === 'done' ? word('check', statusText) : statusText),
      showSplit && h('i', { className: 'pe-divider', 'aria-hidden': true }),
      showSplit && h('input', { type: 'range', min: 0, max: 100, defaultValue: split.current, ref: comparisonSlider, className: 'pe-split',
        'aria-label': say('拖动对比调整前后', 'Slide to compare edits'), onChange: e => setSplit(+e.target.value) })),
    available && row('phg-between pe-output',
      button(word('zoom', zoom ? say('还原全图', 'Fit image') : say('放大细节', 'Zoom in')),
        () => setZoom(zoom ? null : { x: .5, y: .5 }), { className: 'pe-zoom', disabled: !ready, 'aria-pressed': !!zoom,
          title: say('双击照片可放大该处，两侧同步缩放', 'Double-click a detail to zoom both sides') }),
      button(word('undo', returnEdit && !manual ? say('返回预览前', 'Exit preview') :
        trialActive ? say('撤销去灰增透', 'Undo tone boost') : say('撤销本轮', 'Undo edit')), undoEdit, {
        className: 'pe-undo', disabled: disabled || (!manual && !changed && !returnEdit),
        title: returnEdit && !manual ? say('回到查看记录前的效果，包括尚未保存的调整。', 'Go back to the look before browsing history.') :
          say('回到本轮调整之前，不删除修图记录。', 'Revert this edit without deleting history.') }),
      h('p', { className: 'ps-note pe-foot' },
        failed ? say('未能更新预览，请重试。', 'Preview unavailable. Retry the render.') :
        manual ? say('快速预览中，高清预览完成后可保存。', 'Save once the detailed preview is ready.') :
        splitView ? say('左侧仅供对照，保存和导出均采用右侧效果。', 'Saving and exporting use the full right image.') :
        embedded && !art ? say('导出尺寸受机内 JPEG 分辨率限制。', 'Export resolution is limited to the camera JPEG.') :
        dirty && !task.direct ? say('保存后用于整组导出。', 'Save to include this edit in the set.') : null)),
    sequence && h(EditSequence, { sequence, task, values, dirty, hiddenDraft, disabled, ready, say, word,
      move, saveNext: () => saveAndGo(next) }));
  const installer = showArtHelp && artInstaller(artTarget);
  const installHelp = showArtHelp && h('aside', { className: 'pe-install', 'aria-label': say('启用 RAW 精修', 'Enable RAW editing') },
    h('div', { className: 'pe-install-text' },
      h('strong', null, say('启用 RAW 精修', 'Enable RAW editing')),
      installer.name && h('span', { className: 'ps-note' }, installer.name),
      h('p', null, installer.mac ?
        say('把 ART 拖入「应用程序」，打开一次后点「重新检测」。', 'Move ART to Applications, open it once, then check again.') :
        installer.name ? say('按默认路径安装免费的 ART，完成后点「重新检测」。', 'Install the free ART app in its default folder, then check again.') :
          say('安装适合本机的 ART 后，点「重新检测」。', 'Install ART for your system, then check again.'))),
    row('pe-install-actions',
      h('a', { className: 'pe-download-art', href: installer.url, target: '_blank', rel: 'noopener noreferrer',
        title: installer.url }, word('download', installer.name ? say('下载 ART', 'Download ART') : say('ART 下载页', 'ART downloads'))),
      button(busy === 'refreshArt' ? say('检测中…', 'Checking…') : say('重新检测', 'Check again'),
        () => refreshArt(!!returnEdit || !same(values, entry.saved)), { disabled }),
      item.hasPreview && button(say('继续使用 JPEG 预览', 'Keep JPEG preview'), () => {
        setHideArtHelp(true);
        patch({ notice: '', error: '' });
      }, { className: 'ps-link', disabled })));
  return h('section', { className: 'pe-editor', ref: editor, tabIndex: -1, onKeyDown: editKeys },
    h('dialog', { className: 'po-leave', ref: leave, 'aria-label': say('调整未保存', 'Unsaved adjustments') },
      h('h2', null, hiddenDraft ? say('预览前的调整还没保存', 'Your earlier edit is unsaved') :
        say('保留这次调整吗？', 'Keep these changes?')),
      h('p', null, hiddenDraft ? say('退出会放弃预览前的调整。可以先返回那一版，再决定是否保存。', 'Leaving discards the earlier edit. Return to it to save your changes.') :
        failed ? say('预览失败，可以返回重试。', 'Preview failed. Return to retry.') :
        !ready ? say('预览更新后就能保存。', 'Wait for the preview to finish before saving.') :
          returnEdit ? say('保存的是当前预览。要找回之前的调整，请继续调整，再点「返回预览前」。', 'Save the current preview, or keep editing and exit preview to recover your earlier settings.') :
          task.direct ? say('保存后可以从最近任务继续修图。', 'Resume the saved edit from recent tasks.') :
          say('保存后，整组导出就会用这张照片的新效果。', 'Group export will use the saved edit.')),
      row('po-leave-actions',
        button(destination ? say('不保存切换', 'Switch without saving') : say('不保存返回', 'Leave without saving'),
          () => { leave.current.close(); if (destination) sequence.move(destination); else back(); }, { disabled, className: 'ps-link' }),
        !hiddenDraft && button(say('继续调整', 'Keep editing'), () => leave.current.close()),
        hiddenDraft ? button(say('返回预览前', 'Exit preview'), () => {
          leave.current.close();
          undoEdit();
        }, { className: 'phg-primary' }) : button(destination ? say('保存并切换', 'Save and switch') : say('保存并返回', 'Save and return'), async () => {
          leave.current.close();
          await saveAndGo(destination);
        }, { disabled: disabled || !ready, className: 'phg-primary' }))),
    row('pe-title',
      button(word('back', backLabel), () => move(null),
        { className: 'pe-back', disabled }),
      h('strong', { title }, task.direct ? title : position + ' · ' + title),
      h('span', { className: 'ps-note', role: 'status' }, hiddenDraft ? say('预览前有未保存调整', 'Earlier edit unsaved') :
        dirty ? say('调整未保存', 'Unsaved preview') :
        entry.saved ? task.direct ? say('已保存 · 图库显示已修', 'Saved · shown in gallery') :
          say('已保存到当前任务', 'Saved in this task') : say('原片只读', 'Read only')),
      row('pe-file-actions',
        deskButton,
        available && button(word('save', task.direct ? say('保存调整', 'Save adjustments') : say('保存到任务', 'Save to task')),
          () => saveAndGo(),
          { disabled: disabled || !dirty || !ready, className: dirty && ready ? 'phg-primary' : 'phg-secondary',
            title: task.direct ? say('在本机保存调整参数，原片保持不变。', 'Save settings locally and leave the original unchanged.') :
              say('整组导出时使用这版效果，不修改原片。', 'Use this look in the set export. The original stays unchanged.') }),
        available && button(word('download', exporting ? t('loading') : say('导出这张', 'Export photo')), exportCopy,
          { disabled: disabled || !ready || !!comparingBusy, className: !confirmedSet && !dirty && (task.direct || emphasizeExport || entry.saved) ? 'phg-primary' : 'pe-export',
            title: say('只下载这张照片的当前效果为 JPEG，不改变已保存的调整。', 'Download this preview as a JPEG without changing the saved edit.') }),
        confirmedSet && button(dirty ? say('保存并预览整组', 'Save & preview set') :
          say('导出整组 · ' + sequence.ids.length + ' 张', 'Export set · ' + sequence.ids.length), previewSet,
          { className: dirty ? 'pe-export' : 'phg-primary', disabled: disabled || !!hiddenDraft || (dirty && !ready),
            title: say('预览已确认的整组照片，再下载 ZIP。', 'Preview the confirmed set before downloading the ZIP.') }))),
    installHelp,
    h('div', { className: 'pe-grid', style: panelWidth?.current ? { '--pe-panel-width': panelWidth.current + 'px' } : undefined }, left,
      h(EditorSeparator, { panelWidth, say }),
      h('div', { className: 'pe-right' },
        row('pe-heading',
          h('h2', null, task.direct ? say('独立修图', 'Standalone edit') : say('单张修图', 'Edit photo')),
          needsArt && !showArtHelp && button(say('启用 RAW 精修', 'Enable RAW editing'),
            () => setHideArtHelp(false), { className: 'pe-enable-art', disabled }),
          artVersion && h('label', { className: 'pe-engine' },
            h('span', null, say('显影方式', 'Source')),
            h('select', { value: engine, 'aria-label': say('照片起点', 'Starting look'),
            title: 'ART ' + artVersion + ' · ' + say('选择修图和导出的起点。「对比对象」只影响左侧画面。', 'Choose the starting look for editing and export, independent of the left reference.'),
            disabled: disabled || !!manual, onChange: e => switchSource(e.target.value) },
            camera && h('option', { value: 'art-camera' }, say('RAW · 参考机内', 'RAW · Camera match')),
            h('option', { value: 'art' }, raw ? say('RAW · 标准', 'RAW · Standard') : say('JPEG · 标准', 'JPEG · Standard')),
            item.hasPreview && h('option', { value: 'quick' }, embedded ? say('机内 JPEG', 'Camera JPEG') : say('快速预览 · JPEG', 'Quick · JPEG'))))),
        h('div', { className: 'pe-tools', role: 'group', 'aria-label': say('修图工具', 'Editing tools') },
          available && button(word('tune', say('手动调整', 'Sliders')), () => setTools('manual'),
            { 'aria-pressed': tools === 'manual', disabled: flow.locked,
              title: say('在本机调整光线与色彩', 'Adjust light and color locally') }),
          button(word('talk', say('AI 对话', 'AI chat')), () => setTools('chat'),
            { 'aria-pressed': tools === 'chat', disabled: flow.locked,
              title: say('带着当前参数继续修图，打开对话不会发送照片。', 'Continue from this look. Opening the chat sends nothing.') }),
          button(word('time', say('修图记录', 'Versions') + (edits.length ? ' · ' + edits.length : '')),
            () => setTools('history'), { 'aria-pressed': tools === 'history', disabled: flow.locked,
              title: say('回看和比较这张照片的各版效果', 'Review and compare earlier edits') })),
        flow.locked && row('phg-between ps-progress', h('span', { role: 'status', title: flow.status }, flow.status),
          button(busy === 'planPhoto' ? say('取消', 'Cancel') : say('暂停', 'Pause'), flow.stop)),
        feedback,
        problem && h('p', { className: 'phg-error', role: 'alert' }, problem),
        h('div', { className: 'pe-body' },
          h('div', { className: 'pe-scroll', ref: inspector, role: 'region', tabIndex: 0,
            'aria-label': say('修图对话、记录和调整参数', 'Conversation, history and controls') },
            history || sliders ||
            h('div', { className: 'pe-thread' },
              !thread.length && !visiblePlan && !missing && h('div', { className: 'pe-greeting' },
                h('strong', null, say('修图示例', 'Examples')),
                row('', ...[say('保留高光，提亮暗部', 'Lift shadows, protect highlights'), say('让颜色更自然', 'Make colors more natural')]
                  .map(text => button(text, () => patch({ photoDraft: text }), { key: text, disabled,
                    title: say('填入要求，确认后再发送', 'Fill the prompt without sending') })))),
              thread.map(turn),
              visiblePlan && h(EditPlan, { flow, say, canRun, draft, locked: disabled || !!manual, applyView: set,
                current: change => same(change.adjustments, values) && same(change.before, before),
                compareVersion: change => compareVersion({ ...change, engine }) }),
              ready && trialNotice)),
          tools === 'chat' && h('div', { className: 'pe-dock' }, !missing && composer,
            !missing && h('p', { className: 'pe-disclosure', role: 'status', title: editing?.model },
              notice, editing?.preference && say(' 已附修图偏好。', ' Edit preferences included.')),
            missing && row('phg-between pe-offline', h('span', { className: 'ps-note' }, !editing?.mode ?
              say('正在检查模型…', 'Checking model…') : say('请在 DSH 配置可用模型。', 'Configure a model in DSH.')),
              preferenceButton, editing?.mode && button(say('重新检查模型', 'Check model again'), editing.refresh, { disabled })))))));
}
