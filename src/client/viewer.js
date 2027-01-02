// Embedded into apply(ctx) by scripts/build.mjs. Only the active view owns large JPEGs.
const embedded = item => item?.previewSource === 'rw2-embedded';
const missingLabel = item => item.pair === 'raw-only' ? 'noEmbedded' : 'unsupported';

function jpegBytes(dataUrl) {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  let bytes;
  if (Uint8Array.fromBase64) bytes = Uint8Array.fromBase64(base64);
  else {
    const binary = atob(base64);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; ++i) bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function photoUrl(view, id, dataUrl) {
  const blob = new Blob([jpegBytes(dataUrl)], { type: 'image/jpeg' });
  releasePhoto(view, id);
  const url = URL.createObjectURL(blob);
  view.urls.set(id, url);
  return url;
}

function releasePhoto(view, id) {
  const url = view.urls.get(id);
  if (url) URL.revokeObjectURL(url);
  view.urls.delete(id);
}

function endView(view) {
  if (!view) return;
  if (view.previewTimer != null) clearTimeout(view.previewTimer);
  view.controller.abort();
  for (const id of view.urls.keys()) releasePhoto(view, id);
}

function viewerIcon(name, size = 18) {
  const paths = {
    search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5',
    spark: 'm9 3 2.3 6.7L18 12l-6.7 2.3L9 21l-2.3-6.7L0 12l6.7-2.3zM19 2v6m-3-3h6',
    back: 'M20 12H4m7-7-7 7 7 7', prev: 'm15 5-7 7 7 7', next: 'm9 5 7 7-7 7',
    info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v5m0-9v.5',
    close: 'M6 6l12 12M18 6 6 18', keep: 'm4 12 5 5L20 6', reject: 'M6 6l12 12M18 6 6 18',
    candidate: 'm12 3 2.8 5.8 6.4.9-4.6 4.5 1.1 6.4L12 17.5l-5.7 3.1 1.1-6.4-4.6-4.5 6.4-.9z',
    unmarked: 'M4 5v6h6M4 11a8 8 0 1 1 1.6 6', plus: 'M5 12h14m-7-7v14', minus: 'M5 12h14',
    camera: 'M3 7h4l2-3h6l2 3h4v13H3zM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
    copy: 'M8 8h13v13H8zM4 16H3V3h13v1',
  };
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', stroke: 'currentColor', strokeWidth: 1.75,
    fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }, h('path', { d: paths[name] }));
}

function exposureText(meta = {}) {
  return [meta.aperture && `ƒ/${meta.aperture}`, meta.exposureSeconds && (meta.exposureSeconds < 1
    ? `1/${Math.round(1 / meta.exposureSeconds)} s` : `${meta.exposureSeconds} s`),
    meta.iso && `ISO ${meta.iso}`, meta.focalLengthMm && `${meta.focalLengthMm} mm`].filter(Boolean).join(' · ');
}

function usePhotoViewer({ data, byId, rows, notes, root, onModalChange, mounted, readImage, loadThumbnail,
    thumbnailView, mark, marks, saving, status, setStatus }) {
  const demo = data.scanId === 'sample';
  const [viewer, setViewer] = useState(null), [zoom, setZoom] = useState([1, 1]), [sync, setSync] = useState(false);
  const [originals, setOriginals] = useState({}), [info, setInfo] = useState(false);
  const modal = useRef(null), opener = useRef(null), viewing = useRef(null);
  const actions = usePhotoActions({ data, byId, readImage, mounted, open, setInfo });
  const single = viewer?.length === 1;
  const sequence = viewing.current?.sequence ?? [];
  const viewerIndex = single ? sequence.indexOf(viewer[0]) : -1;
  const start = Math.max(0, Math.min(viewerIndex - 3, sequence.length - 7));
  const nearby = viewerIndex < 0 ? [] : sequence.slice(start, start + 7);
  useEffect(() => () => endView(viewing.current), []);
  useEffect(() => {
    onModalChange(Boolean(viewer));
    if (viewer) modal.current?.focus();
    else if (opener.current?.isConnected) opener.current.focus();
    else if (opener.current) root.current?.focus();
    return () => onModalChange(false);
  }, [Boolean(viewer)]);
  useEffect(() => {
    if (!viewer) return;
    // Loading, decoding and closing the information panel can remove the focused button.
    if (!actions.menuOpen && document.activeElement === document.body) modal.current?.focus({ preventScroll: true });
  }, [viewer, info, originals, saving, actions.menuOpen]);
  useEffect(() => {
    if (!viewer || ![t('localSaved'), t('saved')].includes(status)) return;
    const timeout = setTimeout(() => setStatus(''), 1400);
    return () => clearTimeout(timeout);
  }, [viewer, status]);
  useEffect(() => {
    // Wait for fast key repeats to settle. The strip never requests full images.
    if (demo || nearby.length < 2) return;
    const timer = setTimeout(() => nearby.forEach(id => { void loadThumbnail(id); }), 110);
    return () => clearTimeout(timer);
  }, [viewer, sequence.length]);

  function editedSource(view, id) {
    if (!view?.gallery) return;
    const original = view.flipped.has(id) ? !view.gallery.originals : view.gallery.originals;
    if (original) return;
    return view.gallery.edits.get(id)?.detail;
  }
  async function loadOriginal(id) {
    const view = viewing.current;
    const edited = editedSource(view, id);
    if (!view?.ids.includes(id) || (!edited && (demo || !byId.get(id)?.hasPreview)) || view.requested.has(id) || view.raw?.id === id) return;
    view.requested.add(id);
    const controller = new AbortController();
    view.loads.set(id, controller);
    const signal = AbortSignal.any([mounted.current.signal, view.controller.signal, controller.signal]);
    setOriginals(old => ({ ...old, [id]: { status: 'loading' } }));
    try {
      const image = edited ? await edited(signal) : await readImage(id, 'full', signal);
      if (signal.aborted) return;
      const url = photoUrl(view, id, image);
      setOriginals(old => ({ ...old, [id]: { status: 'ready', url } }));
    } catch {
      if (signal.aborted) return;
      view.requested.delete(id);
      setOriginals(old => ({ ...old, [id]: { status: 'error' } }));
    }
  }
  async function develop(id) {
    const view = viewing.current;
    if (demo || !byId.get(id)?.canDecodeRaw || view?.ids.length !== 1 || view.ids[0] !== id || view.raw ||
        view.previewTimer != null || originals[id]?.status === 'loading') return;
    const controller = new AbortController();
    view.raw = { id, controller };
    const signal = AbortSignal.any([mounted.current.signal, view.controller.signal, controller.signal]);
    const update = patch => setOriginals(old => ({ ...old, [id]: { ...old[id], ...patch } }));
    update({ decoding: true, rawError: '' });
    try {
      const value = await callHost({ method: 'decodeRaw', scanId: data.scanId, assetId: id }, signal);
      if (signal.aborted) return;
      if (value.size !== 'decoded' || value.source !== 'raw' || value.mime !== 'image/jpeg' ||
          !/^data:image\/jpeg;base64,/.test(value.dataUrl)) throw new Error(t('unavailable'));
      view.requested.delete(id);
      update({ status: 'decoded', url: photoUrl(view, id, value.dataUrl), dimensions: value.width + ' × ' + value.height });
    } catch (error) {
      if (!signal.aborted) update({ rawError: error.code === 'RAW_BUSY' ? t('rawBusy') : error.message });
    } finally {
      view.raw = null;
      if (viewing.current === view && !mounted.current.signal.aborted) update({ decoding: false });
    }
  }

  function open(ids, { sequence = rows.map(item => item.assetId), gallery = viewing.current?.gallery } = {}) {
    actions.dismiss();
    const paging = !!viewing.current && ids.length === 1;
    if (!viewing.current) {
      opener.current = document.activeElement;
      setInfo(false);
    }
    endView(viewing.current);
    const view = { ids, sequence, gallery, flipped: new Set(), loads: new Map(),
      controller: new AbortController(), requested: new Set(), urls: new Map() };
    viewing.current = view;
    setViewer(ids);
    setStatus('');
    setZoom([1, 1]);
    setOriginals({});
    // Gallery edits and unedited sources share the same paging cancellation.
    if (!paging) {
      ids.forEach(id => { void loadOriginal(id); });
    } else if (editedSource(view, ids[0]) || (!demo && byId.get(ids[0])?.hasPreview)) {
      setOriginals({ [ids[0]]: { status: 'loading' } });
      view.previewTimer = setTimeout(() => {
        view.previewTimer = null;
        if (!view.controller.signal.aborted && viewing.current === view) void loadOriginal(ids[0]);
      }, 100);
    }
  }
  function switchPreview(id) {
    const view = viewing.current;
    if (!view?.gallery?.edits.has(id) || view.raw?.id === id) return;
    if (view.previewTimer != null) { clearTimeout(view.previewTimer); view.previewTimer = null; }
    if (!view.flipped.delete(id)) view.flipped.add(id);
    view.loads.get(id)?.abort();
    view.requested.delete(id);
    releasePhoto(view, id);
    changeZoom(view.ids.indexOf(id), 0);
    setOriginals(old => ({ ...old, [id]: null }));
    void loadOriginal(id);
  }
  function navigate(delta) {
    const id = viewerIndex >= 0 && sequence[viewerIndex + delta];
    if (id) open([id], { sequence });
  }
  function close() {
    actions.dismiss();
    endView(viewing.current);
    viewing.current = null;
    setViewer(null);
    setOriginals({});
  }

  function photoEvidence(item, studio) {
    const meta = item.metadata ?? {};
    const exposure = exposureText(meta);
    const relations = data.catalog?.relations ?? [];
    const related = relations.filter(rel => rel.assetIds.includes(item.assetId) || item.files.some(file => file.id === rel.fileId));
    const fields = [
      [t('localeCode') === 'zh' ? 'AI 画面描述 · 仅供参考' : 'AI description · may be inaccurate',
        notes?.get(item.assetId)?.filter(Boolean).join(' · ')],
      [t('capturedAt'), item.capturedAt ? item.capturedAt.replace('T', ' ') + ` · ${meta.timeOffset ?? t('zone')}` : t('unknownDate')],
      [t('device'), item.camera ?? t('unknownCamera')], [t('lens'), meta.lens], [t('settings'), exposure],
      [t('dimensions'), meta.width && meta.height ? `${meta.width} × ${meta.height}` : null],
      [t('metadataSource'), demo ? t('demo') : embedded(item) ? item.name + ' · ' + t('embedded') :
        item.files.find(file => file.id === item.metadataFileId)?.name ?? t('no-jpeg')],
      [t('associated'), item.files.map(file => file.name).join(' · ')],
      [t('nearby'), related.length ? related.map(rel => data.catalog.files.find(file => file.id === rel.fileId)?.name).filter(Boolean).join(' · ') + ` · ${t('pending')}` : null],
    ];
    const id = item.assetId;
    const image = originals[id];
    const decoded = image?.status === 'decoded';
    return h('aside', { className: 'phg-evidence', 'aria-label': t('info') },
      h('header', null, h('h2', null, t('info')), button(viewerIcon('close'), () => setInfo(false), { 'aria-label': t('close') })),
      h('dl', null, fields.filter(([, value]) => value).flatMap(([label, value]) =>
        [h('dt', { key: label + 'label' }, label), h('dd', { key: label }, value)])),
      ['missing', 'unreadable'].includes(meta.status) && h('p', null, t(meta.status)),
      studio.links(id),
      single && !data.indexing && item.canDecodeRaw && !decoded && !editedSource(viewing.current, id) && h('div', { className: 'pv-raw' },
        h('p', null, item.hasPreview ? t('detailHint') : t('decodeHint')),
        !image?.decoding && button(t('decode'), () => develop(id), { disabled: image?.status === 'loading' })),
      decoded && h('p', null, t('decoded') + ' · ' + image.dimensions),
      image?.rawError && h('p', { role: 'alert', className: 'phg-error' }, image.rawError));
  }

  function center(frame) {
    frame.style.removeProperty('--pv-x');
    frame.style.removeProperty('--pv-y');
    delete frame.dataset.panX;
    delete frame.dataset.panY;
  }
  useEffect(() => {
    if (!viewer || typeof ResizeObserver === 'undefined' || !modal.current) return;
    const observer = new ResizeObserver(entries => entries.forEach(entry => center(entry.target)));
    modal.current.querySelectorAll('.pv-canvas').forEach(frame => observer.observe(frame));
    return () => observer.disconnect();
  }, [viewer, originals, info]);
  function changeZoom(index, step) {
    // Keep the same img node and its decoded pixels throughout the zoom gesture.
    modal.current?.querySelectorAll('.phg-view').forEach((pane, i) => {
      const frame = pane.querySelector('.pv-canvas');
      if (frame && (index === i || (!single && sync))) center(frame);
    });
    setZoom(old => old.map((value, i) => index === i || (!single && sync)
      ? (step ? Math.min(4, Math.max(1, value + step)) : 1) : value));
  }

  // Use the fitted image as the zoom base. Letterboxing must not increase the pan range.
  function gestures(index) {
    const scale = zoom[index];
    return {
      'data-zoomed': scale > 1 || undefined, title: t('zoomHint'),
      onDoubleClick: () => changeZoom(index, scale === 1 ? 1 : 0),
      onPointerDown: event => {
        if (event.button !== 0 || scale === 1) return;
        const frame = event.currentTarget;
        frame.setPointerCapture(event.pointerId);
        frame.dataset.x = event.clientX - (Number(frame.dataset.panX) || 0);
        frame.dataset.y = event.clientY - (Number(frame.dataset.panY) || 0);
      },
      onPointerMove: scale === 1 ? undefined : event => {
        const frame = event.currentTarget;
        if (!frame.hasPointerCapture(event.pointerId)) return;
        const photo = frame.firstElementChild;
        const width = frame.clientWidth, height = frame.clientHeight;
        const ratio = photo.naturalWidth / photo.naturalHeight || 1;
        const bound = (offset, limit) => limit > 0 ? Math.min(limit, Math.max(-limit, offset)) : 0;
        const x = bound(event.clientX - frame.dataset.x, (Math.min(width, height * ratio) * scale - width) / 2);
        const y = bound(event.clientY - frame.dataset.y, (Math.min(height, width / ratio) * scale - height) / 2);
        frame.dataset.panX = x;
        frame.dataset.panY = y;
        frame.style.setProperty('--pv-x', x + 'px');
        frame.style.setProperty('--pv-y', y + 'px');
      },
    };
  }

  function zoomTools(index) {
    const scale = zoom[index];
    return h('div', { className: 'pv-zoom' },
      button(viewerIcon('minus'), () => changeZoom(index, -.25), { 'aria-label': t('zoomOut'), disabled: scale <= 1 }),
      button(scale === 1 ? t('fit') : Math.round(scale * 100) + '%', () => changeZoom(index, 0), { title: t('fitHint') + ' (0)' }),
      button(viewerIcon('plus'), () => changeZoom(index, .25), { 'aria-label': t('zoomIn'), disabled: scale >= 4 }));
  }
  function infoButton(index) {
    const shown = info === index;
    return button(viewerIcon('info', 20), () => setInfo(shown ? false : index), {
      className: 'pv-info', 'aria-label': t('info'), 'aria-expanded': shown, title: t('info') + (single ? ' (I)' : ''),
    });
  }
  function sourceTools(item) {
    if (demo) return null;
    const id = item.assetId, image = originals[id];
    if (image?.decoding) return h('div', { className: 'pv-progress' },
      h('span', { role: 'status' }, t('decoding')), button(t('cancelDecode'), () => viewing.current?.raw?.controller.abort()));
    if (image?.status !== 'decoded') return null;
    return item.hasPreview ? button(t('backPreview'), () => {
      releasePhoto(viewing.current, id);
      void loadOriginal(id);
      changeZoom(viewer.indexOf(id), 0);
    }, { className: 'pv-load' }) : h('span', { className: 'pv-source' }, t('decoded'));
  }

  function imageError(id, url) {
    const view = viewing.current;
    if (view?.urls.get(id) !== url) return;
    releasePhoto(view, id);
    view.requested.delete(id);
    setOriginals(old => ({ ...old, [id]: { status: 'error' } }));
  }


  function filmstrip() {
    if (!single || nearby.length < 2) return null;
    return h('nav', { className: 'pv-strip', 'aria-label': t('strip') }, nearby.map(id => {
      const shot = byId.get(id);
      // Reuse the current proof or an existing thumbnail. Do not launch ART
      // for neighboring RAW files while paging through a directory.
      const view = viewing.current;
      const preview = editedSource(view, id) && view.gallery.edits.get(id).preview;
      const saved = preview && (preview.pictures.cache.get(savedPreviewKey(preview)) ?? originals[id]?.url);
      return h('button', { type: 'button', key: id, className: 'pv-film-frame',
        'aria-current': id === viewer[0] ? 'true' : undefined, 'aria-label': shot.name, title: shot.name,
        onClick: () => { if (id !== viewer[0]) open([id], { sequence }); } },
        saved ? h('img', { src: saved, alt: '' }) : thumbnailView(shot));
    }));
  }
  function picks(id) {
    const active = marks[id];
    return h('div', { className: 'pv-picks' }, ['keep', 'candidate', 'reject', 'unmarked'].map(key => {
      const clear = key === 'unmarked';
      return button(h('span', null, viewerIcon(key, 16), clear ? null : t(key)), () => mark(key, [id]), {
        key, disabled: saving || (clear && !active), 'aria-label': t(key), title: t(key),
        'data-mark': key, 'aria-pressed': clear ? undefined : active === key,
      });
    }));
  }
  function arrow(step) {
    const back = step < 0;
    const label = t(back ? 'previous' : 'next');
    return button(viewerIcon(back ? 'prev' : 'next', 22), () => navigate(step), {
      className: 'pv-arrow ' + (back ? 'pv-prev' : 'pv-next'), title: label, 'aria-label': label,
      disabled: !sequence[viewerIndex + step],
    });
  }
  function currentImage(index) {
    return modal.current?.querySelectorAll('.phg-view')[index]?.querySelector('.pv-canvas img');
  }
  function copyPane(index) {
    const id = viewer[index], image = currentImage(index);
    const edited = editedSource(viewing.current, id);
    if ((demo && !edited) || (image && image.src === originals[id]?.url)) void actions.copy(byId.get(id), 'image', { image, edited });
  }
  function pane(id, index, studio) {
    const item = byId.get(id), image = originals[id];
    const source = image?.url;
    const exposure = exposureText(item.metadata);
    const name = demo ? (t('localeCode') === 'zh' ? item.caption : item.captionEn) : item.name;
    const edited = editedSource(viewing.current, id);
    const hasImage = (demo && !edited) || !!source;
    const zh = t('localeCode') === 'zh';
    return h('section', { className: 'phg-view', key: id },
      h('header', { className: 'pv-head' },
        h('div', { className: 'pv-title' },
          single && button(h('span', null, viewerIcon('back'), t('backGrid')), close, { 'aria-label': t('closePhoto'), className: 'pv-back' }),
          h('strong', { title: item.name }, name),
          viewing.current?.gallery?.edits.has(id) && button(edited ? (zh ? '查看原图' : 'Show original') : (zh ? '查看已修' : 'Show edit'),
            () => switchPreview(id), { className: 'pv-load', disabled: !!image?.decoding,
              title: edited ? (zh ? '正在查看独立修图效果' : 'Showing saved edit') : (zh ? '正在查看原图' : 'Showing original') }),
          sourceTools(item)),
        single && viewerIndex >= 0 && h('span', { className: 'pv-count', 'aria-live': 'polite' }, (viewerIndex + 1) + ' / ' + sequence.length),
        h('div', { className: 'pv-tools' }, single && studio.deskButton, (hasImage || item.hasPreview) && zoomTools(index),
          button(viewerIcon('copy'), () => copyPane(index), { className: 'pv-copy', disabled: !hasImage,
            'aria-label': actions.copyLabel, title: actions.copyLabel + (single ? ' (Ctrl / ⌘ + C)' : '') }),
          infoButton(index))),
      h('div', { className: 'pv-body' },
        h('div', { className: 'pv-stage', onContextMenu: event => actions.photoMenu(event, id, {
          pane: index, image: currentImage(index), edited,
          zoom: hasImage && { id: 'zoom', label: t(zoom[index] === 1 ? 'zoomIn' : 'fitHint'),
            run: () => changeZoom(index, zoom[index] === 1 ? 1 : 0) },
        }) },
          hasImage ? h('div', { className: 'pv-canvas',
            style: { '--pv-scale': zoom[index] }, ...gestures(index) },
            demo && !edited ? h('div', { className: 'pv-sample', role: 'img', 'aria-label': item.name }, thumbnailView(item))
              : h('img', { src: source, alt: item.name, draggable: false, onError: () => imageError(id, source),
                style: { width: '100%', height: '100%' } }))
            : image?.status === 'loading' ? h('span', { className: 'pv-loading', role: 'status' }, t('loading'))
            : h('div', { className: 'pv-missing' }, viewerIcon('camera', 32),
              h('p', null, edited ? (zh ? '无法生成已修预览，请重试或查看原图。' : 'Edit unavailable. Retry or view original.') : t(!item.hasPreview ? missingLabel(item) : 'unavailable')),
              (item.hasPreview || edited) && button(t('retry'), () => loadOriginal(id), { disabled: !!image?.decoding }),
              !data.indexing && !item.hasPreview && item.canDecodeRaw && info !== index && button(t('info'), () => setInfo(index))),
          single && viewerIndex >= 0 && arrow(-1), single && viewerIndex >= 0 && arrow(1)),
        info === index && photoEvidence(item, studio)),
      h('footer', { className: 'pv-bottom' },
        single && h('div', { className: 'pv-meta' }, h('strong', null, item.camera ?? item.name),
          h('span', null, exposure || item.capturedAt?.replace('T', ' '))),
        filmstrip(), studio.viewerTools(id) ?? row('po-view-tools', picks(id), single && studio.singleAction(id))));
  }

  function lightbox(studio) {
    function keys(event) {
      if (actions.menuOpen) return;
      if (single && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey &&
          event.key.toLowerCase() === 'c' && !event.nativeEvent?.isComposing &&
          !window.getSelection?.()?.toString() && (demo || originals[viewer[0]]?.url)) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) copyPane(0);
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent?.isComposing) return;
      const key = event.key;
      if (single && (key === 'ArrowLeft' || key === 'ArrowRight')) navigate(key === 'ArrowLeft' ? -1 : 1);
      else if (single && ['=', '+', '-', '0'].includes(key)) changeZoom(0, key === '0' ? 0 : key === '-' ? -.25 : .25);
      else if (single && key.toLowerCase() === 'i') setInfo(info === 0 ? false : 0);
      else if (key === 'Escape' && info !== false) { setInfo(false); event.stopPropagation(); }
      else return trapKeys(event, modal.current, close);
      event.preventDefault();
    }
    return h('div', { className: 'phg-modal', role: 'dialog', 'aria-modal': true,
      'aria-label': t('preview'), ref: modal, tabIndex: -1, onKeyDown: keys, 'data-compare': !single || undefined },
      !single && h('header', { className: 'pv-compare' },
        button(h('span', null, viewerIcon('back'), t('backGrid')), close, { 'aria-label': t('closePhoto') }),
        h('strong', null, t('compare')), row('pv-compare-tools', studio.deskButton,
          button(t('sync'), () => setSync(!sync), { 'aria-pressed': sync }))),
      h('div', { className: 'phg-views' }, viewer.map((id, index) => pane(id, index, studio))),
      status && h('p', { className: 'pv-status', role: 'status' }, status));
  }
  return { viewer, open, close, lightbox, photoMenu: actions.photoMenu, photoActions: actions.photoActions };
}
