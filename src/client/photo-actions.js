// Build a clipboard image only after a user gesture. Zoom, overlays and EXIF
// are not part of the pixels we copy. Never send clipboard data to a model.
async function clipboardPng(source, position, signal) {
  let image = source;
  if (typeof source === 'string') {
    image = new Image();
    image.src = source;
  }
  if (!image.complete) await image.decode();
  signal.throwIfAborted();
  const w = image.naturalWidth, h = image.naturalHeight;
  if (!w || !h) throw new Error('Missing image');
  const canvas = document.createElement('canvas');
  try {
    const sample = Number.isInteger(position);
    const width = sample ? w / 3 : w, height = sample ? h / 2 : h;
    const scale = Math.min(1, 4096 / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, sample ? position % 3 * width : 0, sample ? Math.floor(position / 3) * height : 0,
      width, height, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    signal.throwIfAborted();
    if (!blob) throw new Error('Image conversion failed');
    return blob;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function PhotoActionMenu({ menu, dismiss }) {
  const anchor = useRef(null);
  const { x, y, items } = menu;
  function select(id) {
    const item = items.find(row => row.id === id);
    if (!item || item.disabled) return;
    dismiss();
    menu.trigger?.focus({ preventScroll: true });
    item.run();
  }
  useEffect(() => {
    const away = e => { if (!anchor.current?.contains(e.target)) dismiss(); };
    const keys = e => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      dismiss();
      menu.trigger?.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', keys, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('wheel', dismiss, true);
    if (!primitives.Menu) document.addEventListener('pointerdown', away, true);
    return () => {
      window.removeEventListener('keydown', keys, true);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('wheel', dismiss, true);
      document.removeEventListener('pointerdown', away, true);
    };
  }, [menu]);
  if (primitives.Menu) return h(primitives.Menu, {
    open: true, portal: true, dense: true, autoFocus: true, anchor: null,
    contextual: true, anchorPoint: { x, y }, returnFocus: () => menu.trigger,
    listClassName: 'phg-photo-menu',
    getAnchorRect: () => new DOMRect(x, y, 0, 0),
    items, onClose: dismiss, onSelect: select,
  });
  // Older DSH installations do not have the menu primitive.
  return h('div', { className: 'pv-menu', role: 'menu', ref: anchor,
    style: { left: Math.max(4, Math.min(x, window.innerWidth - 198)), top: Math.max(4, Math.min(y, window.innerHeight - items.length * 38 - 16)) },
    onContextMenu: e => e.preventDefault() },
    items.map(item => button(item.label, () => select(item.id), {
      role: 'menuitem', key: item.id, disabled: item.disabled, autoFocus: item.id === items.find(row => !row.disabled)?.id,
    })));
}

function usePhotoActions({ data, byId, readImage, mounted, open, setInfo }) {
  const [menu, setMenu] = useState(null), [notice, setNotice] = useState(null);
  const writing = useRef(false);
  const zh = t('localeCode') === 'zh';
  const say = (cn, en) => zh ? cn : en;
  const demo = data.scanId === 'sample';
  const copyLabel = say('复制图片', 'Copy image');
  const dismiss = () => setMenu(null);
  useEffect(() => {
    if (!notice || notice.busy) return;
    const timer = setTimeout(() => setNotice(null), notice.error ? 3600 : 1800);
    return () => clearTimeout(timer);
  }, [notice]);
  async function copy(item, kind, options = {}) {
    if (writing.current) return;
    const signal = mounted.current.signal;
    const name = item.name;
    writing.current = true;
    let png;
    try {
      if (kind === 'image') {
        if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
          setNotice({ error: true, text: say('当前环境不支持复制图片。可在修图页导出 JPEG。', 'Image copying is unavailable here. Export a JPEG from the editor.') });
          return;
        }
        setNotice({ busy: true, text: say('正在复制 ', 'Copying ') + name });
        // Capture the clicked frame now, never look up a later selection.
        const fromAtlas = demo && !options.edited;
        png = (async () => {
          const source = fromAtlas ? sampleAtlas : options.image ??
            await (options.edited ? options.edited(signal) : readImage(item.assetId, 'full', signal));
          signal.throwIfAborted();
          return clipboardPng(source, fromAtlas ? item.position : undefined, signal);
        })();
        // Some hosts check activation before the asynchronous image read ends.
        png.catch(() => {});
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      } else {
        const path = data.path;
        const filename = kind === 'path' ? path.replace(/[\\/]$/, '') + (path.startsWith('/') ? '/' : '\\') + name : name;
        await navigator.clipboard.writeText(filename);
      }
      if (!signal.aborted) setNotice({ text: (kind === 'image' ? say('已复制图片', 'Copied image') :
        kind === 'name' ? say('已复制文件名', 'Copied filename') : say('已复制路径', 'Copied path')) + ' · ' + name });
    } catch {
      if (!signal.aborted) setNotice({ error: true, text: say('复制失败，请检查照片和剪贴板权限后重试。', 'Could not copy. Check the photo and clipboard permissions.') });
    } finally {
      if (png) await png.catch(() => {});
      writing.current = false;
    }
  }
  function photoMenu(event, id, options = {}) {
    const item = byId.get(id);
    if (!item) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget;
    // The photo itself is often a non-focusable canvas. Restore keyboard
    // navigation to the lightbox or its actual button after closing a portal.
    const trigger = target.closest('.phg-modal,button') ?? target.querySelector('button:not(:disabled)');
    const bounds = target.getBoundingClientRect();
    const keyboard = !event.clientX && !event.clientY;
    const inViewer = options.pane != null;
    const items = [
      { id: 'image', label: options.edited ? say('复制已修图片', 'Copy edited image') : copyLabel,
        disabled: writing.current || !(demo || options.edited || (inViewer ? options.image : item.hasPreview)),
        run: () => copy(item, 'image', options) },
      { id: 'name', label: say('复制文件名', 'Copy filename'), run: () => copy(item, 'name') },
      !demo && { id: 'path', label: say('复制文件路径', 'Copy file path'), run: () => copy(item, 'path') },
      inViewer ? options.zoom : { id: 'open', label: say('查看大图', 'Open photo'), run: () => open([id], options) },
      { id: 'info', label: t('info'), run: () => {
        if (!inViewer) open([id], options);
        setInfo(options.pane ?? 0);
      } },
    ].filter(Boolean);
    setMenu({ trigger, items, x: keyboard ? bounds.left + 8 : event.clientX, y: keyboard ? bounds.top + 8 : event.clientY });
  }
  return { copy, copyLabel, photoMenu, dismiss, menuOpen: !!menu,
    photoActions: [
      menu && h(PhotoActionMenu, { key: 'menu', menu, dismiss }),
      notice && h('div', { key: 'notice', className: 'pv-copy-status', role: notice.error ? 'alert' : 'status' }, notice.text),
    ] };
}
