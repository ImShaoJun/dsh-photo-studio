// Keep saved previews separate from source thumbnails and AI descriptions.
// The host checks membership, file signatures and revision.
function outputRequest(pictures, payload, signal) {
  const run = async () => {
    signal.throwIfAborted();
    const reply = await callHost(payload, signal);
    signal.throwIfAborted();
    return reply.dataUrl;
  };
  return runPhotoRender(pictures, signal, run);
}

function savedPreviewKey({ task, scanId, assetId, engine, detail = false }) {
  const saved = task.photoEdits?.[assetId];
  return JSON.stringify([scanId, task.id, assetId, engine, saved?.savedAt, saved?.saved, detail]);
}

function OutputThumbnail({ pictures, task, scanId, versionId, assetId, engine, alt, say, detail = false, original }) {
  const key = savedPreviewKey({ task, scanId, assetId, engine, detail });
  // A mounted card keeps its own cache hit even if scrolling other photos
  // evicts that entry from the bounded cross-view cache.
  const [result, setResult] = useState(() => ({ key, src: pictures.cache.get(key) }));
  const placeholder = useRef(null);
  useEffect(() => {
    if (pictures.cache.has(key)) {
      const src = pictures.cache.get(key);
      if (result.key !== key || result.src !== src) setResult({ key, src });
      return;
    }
    let observer, controller, timer, disposed = false;
    function render() {
      if (disposed || controller) return;
      controller = new AbortController();
      const { signal } = controller;
      outputRequest(pictures, { method: 'savedThumbnail', taskId: task.id, revision: task.revision,
        versionId, assetId, scanId, engine, detail }, signal).then(src => {
        if (signal.aborted) return;
        observer?.disconnect();
        if (!detail) {
          if (pictures.cache.size >= MAX_SELECTION) pictures.cache.delete(pictures.cache.keys().next().value);
          pictures.cache.set(key, src);
        }
        setResult({ key, src });
      }, error => {
        if (!signal.aborted) {
          observer?.disconnect();
          setResult({ key, error: error.message });
        }
      });
    }
    // Avoid launching RAW processing for every saved photo in a long gallery,
    // especially when scrolling rapidly or returning to a remembered position.
    if (original && placeholder.current && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(entries => {
        clearTimeout(timer);
        if (entries.at(-1)?.isIntersecting) timer = setTimeout(render, 100);
        else { controller?.abort(); controller = null; }
      }, { root: placeholder.current.closest('.phg-center') });
      observer.observe(placeholder.current);
    } else render();
    return () => { disposed = true; observer?.disconnect(); clearTimeout(timer); controller?.abort(); };
  }, [key, task.revision, versionId]);
  const src = pictures.cache.get(key) ?? (result.key === key && result.src);
  if (!src && original && result.key === key && result.error) {
    return h('span', { title: result.error }, original, h('span', { className: 'phg-edit-fallback' },
      say('已修预览不可用 · 原图', 'Edit unavailable · Original')));
  }
  return src ? h('img', { src, alt, decoding: 'async' }) : h('span', { className: 'po-loading', ref: placeholder },
    result.key === key && result.error ? say('预览失败', 'Preview unavailable') : say('正在更新预览…', 'Updating preview…'));
}

// Keep just the open proof at display resolution. It uses the very same
// checked source and saved parameters as the export, including older picks.
function OutputProof({ task, version, scanId, pictures, items, index, select, say }) {
  const modal = useRef(null);
  const [proof, setProof] = useState({});
  const { assetId, engine, name, issue } = items[index];
  useEffect(() => {
    const dialog = modal.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    if (issue) return;
    const controller = new AbortController(), signal = controller.signal;
    outputRequest(pictures, { method: 'savedThumbnail', detail: true, taskId: task.id, revision: task.revision,
      versionId: version.id, assetId, scanId, engine }, signal).then(src => {
      if (!signal.aborted) setProof({ assetId, src });
    }, error => { if (!signal.aborted) setProof({ assetId, error: error.message }); });
    return () => controller.abort();
  }, [assetId, engine]);
  return h('dialog', { className: 'po-proof', ref: modal, 'aria-label': say('成片预览', 'Photo proof'),
    onCancel: () => select(null), onKeyDown: e => {
      if (e.key === 'ArrowLeft' && index) select(index - 1);
      if (e.key === 'ArrowRight' && index + 1 < items.length) select(index + 1);
    } },
    row('phg-between', h('strong', null, name), button(say('关闭', 'Close'), () => select(null))),
    h('div', { className: 'po-inspect' }, issue || (proof.assetId === assetId ?
      proof.error || h('img', { src: proof.src, alt: name }) : t('loading'))),
    row('phg-between', button(say('上一张', 'Previous'), () => select(index - 1), { disabled: !index }),
      h('span', null, (index + 1) + ' / ' + items.length),
      button(say('下一张', 'Next'), () => select(index + 1), { disabled: index + 1 === items.length })));
}

function OutputScreen({ task, version, scanId, artVersion, byId, pictures, frame, edit, goBack, files, another, say, word, label, deskButton,
  sources, setSources, feedback }) {
  const [state, setState] = useState({ phase: 'idle', parts: {}, errors: {} });
  const job = useRef(null);
  const [proof, setProof] = useState(null);
  const demo = scanId === 'sample', older = task.currentId !== version.id;
  const items = version.items.map(({ assetId }, i) => {
    const row = byId.get(assetId);
    const entry = task.photoEdits?.[assetId];
    const spec = outputSource(row, entry, demo, entry?.saved ? undefined : sources[assetId]);
    return { ...spec, row, assetId, name: outputFilename(row.name, i),
      issue: !spec.valid ? say('缺少可用的原片或预览。', 'No usable source.') :
        usesArt(spec.engine) && !artVersion ? say('需要安装 ART 才能生成这张照片。', 'ART is required to render this photo.') : '' };
  });
  const labels = {
    jpeg: say('原 JPEG', 'Source JPEG'), embedded: say('机内 JPEG', 'Camera JPEG'),
    camera: say('RAW · 参考机内', 'RAW · Camera match'), raw: say('RAW · 标准', 'RAW · Standard'),
    developed: say('JPEG · 标准', 'JPEG · Standard'),
  };
  const total = items.length, count = Object.keys(state.parts).length;
  const failed = Object.keys(state.errors).length;
  const working = state.phase === 'working';
  const ready = state.phase === 'ready';
  const blocked = items.some(item => item.issue);
  const fileName = Array.from(task.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')).slice(0, 60).join('') + '-v' + version.number + '.zip';
  useEffect(() => () => job.current?.abort(), []);
  useEffect(() => {
    if (!state.url) return;
    const url = state.url;
    return () => URL.revokeObjectURL(url);
  }, [state.url]);
  function choose(id, engine) {
    if (job.current) return;
    const parts = { ...state.parts };
    delete parts[id];
    setState({ phase: 'idle', parts, errors: {} });
    setSources({ ...sources, [id]: engine });
  }
  async function prepare() {
    if (job.current || blocked) return;
    const controller = new AbortController(), signal = controller.signal;
    job.current = controller;
    const parts = { ...state.parts }, errors = {};
    try {
      for (const { assetId, name, engine } of items) {
        if (parts[assetId]) continue;
        setState({ phase: 'working', active: assetId, parts: { ...parts }, errors: { ...errors } });
        try {
          const src = await outputRequest(pictures, { method: 'exportPick', scanId, taskId: task.id,
            revision: task.revision, versionId: version.id, assetId, engine }, signal);
          signal.throwIfAborted();
          parts[assetId] = jpegPart(name, jpegBytes(src));
        } catch (error) {
          if (signal.aborted) return;
          if (['TASK_CONFLICT','STALE_TASK','INVALID_TASK','OUTDATED_HOST'].includes(error.code)) throw error;
          errors[assetId] = error.message;
        }
      }
      if (Object.keys(errors).length) {
        setState({ phase: 'failed', parts, errors });
        return;
      }
      const archive = jpegArchive(items.map(item => parts[item.assetId]));
      signal.throwIfAborted();
      const url = URL.createObjectURL(archive);
      // One user-initiated download. Keep a real link for hosts that block
      // asynchronous downloads, without regenerating any of the JPEGs.
      let requested = false;
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        link.click();
        requested = true;
      } catch { /* The explicit download link remains available. */ }
      setState({ phase: 'ready', url, parts, errors, requested });
    } catch (error) {
      if (!signal.aborted) setState({ phase: 'failed', parts: {}, errors: {}, problem: error.message });
    } finally {
      if (job.current === controller) job.current = null;
    }
  }
  function stop() {
    job.current?.abort();
    job.current = null;
    setState(prev => ({ ...prev, phase: 'paused', active: null }));
  }
  const action = working ? button(say('停止生成', 'Stop'), stop) :
    ready ? h('a', { href: state.url, download: fileName, className: 'phg-primary po-download',
      onClick: () => setState({ ...state, requested: true }) },
      word('download', state.requested ? say('重新下载 ZIP', 'Download again') :
        say('下载 ' + total + ' 张 JPEG · ZIP', 'Download ' + total + ' JPEGs · ZIP'))) :
      button(word('download', failed ? say('重试失败的 ' + failed + ' 张', 'Retry ' + failed + ' failed') :
        count ? say('继续生成并下载', 'Resume & download') : say('下载 ' + total + ' 张 JPEG · ZIP', 'Download ' + total + ' JPEGs · ZIP')),
      prepare, { disabled: blocked, className: 'phg-primary' });
  const status = working ? say('正在生成 · ', 'Preparing · ') + label(state.active) :
    ready ? state.requested ? say('已请求下载，请在下载记录中查看。', 'Download requested. Check your downloads.') :
      say('已打包，点击下载保存到本机。', 'Ready. Download to save the ZIP.') :
    failed ? say(failed + ' 张失败。成功的照片已保留。', failed + ' failed. Completed files are kept.') :
    state.phase === 'paused' ? say('已停止，可继续生成。', 'Stopped. Resume any time.') :
    blocked ? say('请检查有提示的照片，或改取原片清单。', 'Review unavailable sources or get the file list.') :
    say('JPEG · 按选片顺序打包为 ZIP', 'JPEG · ZIP in pick order');
  return h('section', { className: 'po-screen' },
    row('phg-between po-nav',
      button(word('back', say('返回选片', 'Back to picks')), goBack, { disabled: working, className: 'ps-link' }),
      row('po-dest', h('h1', { className: 'ps-title' }, say('整组预览', 'Preview set')),
        h('span', { className: 'ps-note', title: task.name }, task.name, say(' · 第 ' + version.number + ' 版', ' · Version ' + version.number))),
      row('po-nav-end', deskButton,
        button(word('list', say('原片清单', 'Source files')), files, { disabled: working, className: 'ps-link' }))),
    older && h('p', { className: 'phg-warn' }, say('仅导出已确认的选片。当前试选版不参与，修图采用任务里已保存的效果。',
      'Only the confirmed selection is included, with its saved edits. The draft is excluded.')),
    feedback,
    proof !== null && h(OutputProof, { task, version, scanId, pictures, items, index: proof, select: setProof, say }),
    h('div', { className: 'po-grid', 'data-square': demo || undefined }, items.map((item, i) => {
      const { assetId, saved, source, engine, row: photo, choices, issue } = item;
      const error = state.errors[assetId] || issue;
      const multiple = choices.length > 1 && artVersion;
      return h('figure', { className: 'po-photo', key: assetId },
        h('button', { type: 'button', className: 'po-frame', onClick: () => setProof(i),
          'aria-label': say('查看成片 · ', 'Inspect · ') + label(assetId), disabled: !!issue || working },
          !issue && (demo || saved || usesArt(engine)) ? h(OutputThumbnail, { pictures, task, scanId,
            versionId: version.id, assetId, engine, alt: label(assetId), say }) :
            frame(assetId, 'po-original', null, false),
          h('span', { className: 'ps-badge' }, String(i + 1).padStart(2, '0')),
          state.parts[assetId] && h('span', { className: 'po-check' }, word('check', say('已生成', 'Ready')))),
        h('figcaption', null,
          row('phg-between', h('strong', { title: item.name }, item.name),
            !older && button(say('修图', 'Edit'), () => edit(assetId),
              { disabled: working, className: 'ps-link' })),
          multiple ? h('select', { value: engine, 'aria-label': say('照片来源 · ', 'Source · ') + label(assetId),
            disabled: working, onChange: e => choose(assetId, e.target.value) }, choices.map(choice =>
              h('option', { value: choice, key: choice }, labels[outputSource(photo, null, demo, choice).source]))) :
            h('span', { className: saved ? 'po-saved' : 'ps-note' }, saved && say('已保存调整 · ', 'Saved edit · '), labels[source]),
          source === 'embedded' && h('small', null, say('尺寸受机内预览限制', 'Limited to the camera preview size')),
          error && h('p', { className: 'phg-error', role: 'alert' }, error)));
    })),
    h('div', { className: 'po-footer' },
      h('div', { role: 'status' }, h('strong', null, state.problem || status),
        working && h('progress', { max: total, value: count + failed, 'aria-label': say('生成进度', 'Export progress') }),
        h('p', { className: 'ps-note' }, working || count ? say('已生成 ' + count + ' / ' + total + ' 张 · ', count + ' / ' + total + ' ready · ') : '',
          ready ? fileName : say('最长边 4096 像素', 'Up to 4096 px'))),
      state.requested ? row('po-download-actions', action,
        button(word('plus', say('再做一组', 'New set')), another, { className: 'phg-primary' })) : action));
}
