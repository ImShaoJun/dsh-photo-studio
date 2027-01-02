// Keep the whole index for grouping, selection and the viewer. Only instantiate
// cards near the viewport. A shared observer watches lightweight row blocks.
function GalleryBlock({ block, observe, renderCard, retain }) {
  const element = useRef(null), measured = useRef(0);
  const [visible, setVisible] = useState(false);
  const [focused, setFocused] = useState(false);
  const mounted = visible || focused;
  useEffect(() => observe(element.current, setVisible), [observe]);
  useEffect(() => {
    if (!mounted) return;
    const release = block.rows.flat().map(id => retain(id));
    return () => release.forEach(fn => fn?.());
  }, [mounted, block]);
  // A task link under a caption can make a row taller. Reuse its measured
  // height when detached rather than moving later photos during a scroll.
  React.useLayoutEffect(() => {
    if (!mounted) return;
    const resize = new ResizeObserver(entries => { measured.current = entries[0].contentRect.height; });
    resize.observe(element.current);
    return () => resize.disconnect();
  }, [mounted, block]);
  return h('div', { ref: element, className: 'phg-block',
    style: mounted ? undefined : { height: measured.current || block.height },
    onFocus: () => setFocused(true),
    onBlur: event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); } },
    mounted && block.rows.map(row => h('div', { className: block.columns ? 'ps-picker' : 'phg-grid', key: row[0],
      style: block.columns ? { gridTemplateColumns: 'repeat(' + block.columns + ', minmax(0, 1fr))' } : undefined },
      row.map(id => renderCard(id, true)))));
}

function canWindowGallery(count) {
  return count > 96 && typeof IntersectionObserver !== 'undefined' && typeof ResizeObserver !== 'undefined';
}

function WindowedGallery({ draw, byId, renderCard, retain, pickerIds }) {
  const container = useRef(null);
  const [width, setWidth] = useState(0);
  React.useLayoutEffect(() => {
    const element = container.current;
    const update = size => { if (size > 0) setWidth(size); };
    update(element.getBoundingClientRect().width);
    const resize = new ResizeObserver(entries => update(entries[0].contentRect.width));
    resize.observe(element);
    return () => resize.disconnect();
  }, []);
  const observe = useMemo(() => {
    const listeners = new Map();
    let observer;
    return (node, listener) => {
      if (!observer) observer = new IntersectionObserver(entries => {
        for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting);
      }, { root: container.current.closest('.phg-center'), rootMargin: '220px 0px' });
      listeners.set(node, listener);
      observer.observe(node);
      return () => {
        observer.unobserve(node);
        listeners.delete(node);
        if (!listeners.size) observer.disconnect();
      };
    };
  }, []);
  const layout = useMemo(() => new WeakMap(), [width, byId]);
  function group(ids) {
    if (!layout.has(ids)) layout.set(ids, pickerIds ? pickerBlocks(ids, width) : galleryBlocks(ids, byId, width));
    return h('div', { className: 'phg-blocks' }, layout.get(ids).map(block =>
      h(GalleryBlock, { key: width + '/' + block.rows[0][0], block, observe, renderCard, retain })));
  }
  return h('div', { className: pickerIds ? 'ps-picker-window' : 'phg-window', ref: container },
    width > 0 && (pickerIds ? group(pickerIds) : draw(group)));
}

// Read-only while indexing. Keep each completed block in filename order so
// incoming EXIF dates never re-sort the photos under the pointer.
function LoadingGallery({ stream, count, total, ready, desk, exit }) {
  const root = useRef(null);
  const { byId, ids, pages } = stream;
  const { mounted, readImage, loadThumbnail, retainCard, thumbnailView } = usePhotoImages(stream);
  const { open, viewer, lightbox, photoMenu, photoActions } = usePhotoViewer({
    data: stream, byId, rows: stream.index, root, mounted, readImage, onModalChange: () => {}, setStatus: () => {},
    loadThumbnail: id => loadThumbnail(id, true), thumbnailView: item => thumbnailView(item, true),
  });
  const zh = t('localeCode') === 'zh';
  const progress = ready ? (zh ? '已全部载入' : 'All photos loaded') :
    (zh ? '正在载入' : 'Loading') + ' ' + count + ' / ' + total + ' ' + t('shots');
  const proceed = () => button(ready ? (zh ? '进入工作台' : 'Continue') : (zh ? '取消载入' : 'Cancel loading'),
    exit, { className: ready ? 'phg-primary' : 'phg-quiet' });
  function explore() { stream.exploring = true; }
  function card(id) {
    const item = byId.get(id);
    return h('article', { className: 'phg-real-card', key: id, style: { '--ratio': galleryRatio(item) } },
      h('button', { type: 'button', className: 'phg-thumb', 'aria-label': item.name,
        onContextMenu: e => { explore(); photoMenu(e, id, { sequence: ids }); },
        onClick: () => { explore(); open([id], { sequence: ids }); } }, thumbnailView(item)),
      h('div', { className: 'phg-caption ps-clip' }, item.name));
  }
  return h('section', { className: 'phg-real ps-stream', 'data-desk': desk, ref: root, tabIndex: -1 },
    h('header', { className: 'phg-row phg-between phg-bar', inert: viewer ? '' : undefined },
      h('strong', { className: 'ps-clip' }, stream.name),
      row('', h('span', { role: 'status' }, progress), proceed()),
      !ready && h('progress', { max: total, value: count, 'aria-label': progress })),
    h('main', { className: 'phg-center', inert: viewer ? '' : undefined, onPointerDown: explore,
      onWheel: explore, onKeyDown: explore, onTouchStart: explore },
      h('div', { className: 'ps-shell', 'data-desk': desk },
        h('div', { className: 'ps-library phg-content' },
          h(WindowedGallery, { byId, renderCard: card, retain: retainCard,
            draw: group => pages.map(page => h('section', { key: page[0] }, group(page))) })))),
    viewer && lightbox({ links: () => null, viewerTools: () => row('', h('span', { role: 'status' }, progress), ready && proceed()) }),
    photoActions);
}
