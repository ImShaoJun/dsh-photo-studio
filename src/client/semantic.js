function useSemantic(settings, scanId) {
  const zh = t('localeCode') === 'zh';
  const say = (cn, en) => zh ? cn : en;
  const [state, setState] = useState(null);
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(''), [error, setError] = useState('');
  const [manual, setManual] = useState(false), [path, setPath] = useState('');
  const [revision, refresh] = useState(0);
  const dialog = useRef(null);
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
  }, [open]);
  useEffect(() => {
    if (settings?.semanticEnabled === undefined || busy) return;
    const cancel = new AbortController();
    let timer;
    async function check() {
      try {
        const value = await callHost({ method: 'semanticStatus' }, cancel.signal);
        if (cancel.signal.aborted) return;
        setState(value);
        if (value.transfer || value.phase === 'indexing' || open) timer = setTimeout(check, 1100);
      } catch {
        if (!cancel.signal.aborted) setError(say('无法读取本地搜图状态。', 'Local search status unavailable.'));
      }
    }
    void check();
    return () => { cancel.abort(); clearTimeout(timer); };
  }, [settings, scanId, open, busy, revision]);

  function manage() {
    setConfirm('');
    setError('');
    setOpen(true);
  }
  async function action(op, source) {
    if (busy) return;
    if ((op === 'clear' || op === 'remove') && confirm !== op) { setConfirm(op); return; }
    setBusy(op);
    setError('');
    setConfirm('');
    try {
      if (op === 'import' && !source) {
        try { source = await ctx.get('uiWorkspace').pickDirectory(); }
        catch { setManual(true); return; }
        if (!source) return;
      }
      const value = await callHost({ method: 'semanticAction', op, source,
        scanId: ['pause', 'resume'].includes(op) ? scanId : undefined });
      setState(value);
      setPath('');
      setManual(false);
    } catch {
      setError(op === 'import' ? say('请检查模型目录及三个文件。', 'Check the folder and all three model files.') :
        say('操作失败，请重试。', 'Operation failed. Please retry.'));
    } finally { setBusy(false); refresh(n => n + 1); }
  }
  if (!state) return {};
  const { enabled, cache, transfer, installed, total, indexed, phase, failed, skipped } = state;
  const current = scanId && scanId === state.scanId && enabled && installed && cache;
  const active = current && phase === 'indexing';
  const progress = transfer ? Math.min(100, Math.floor(100 * transfer.bytes / state.modelSize)) : 0;
  const title = say('本地搜图', 'Local search');
  const problem = {
    download: say('下载或校验失败。请检查网络和磁盘空间，或导入离线模型。', 'Download or verification failed. Check the network and disk space, or import offline.'),
    import: say('导入失败。请核对三个文件的版本与完整性。', 'Import failed. Check all three files and their versions.'),
    index: say('分析失败。请尝试重新分析，或重新导入模型。', 'Indexing failed. Retry or reinstall the model.'),
  }[state.issue];
  const status = !enabled ? say('已关闭', 'Off') : !cache ? say('缓存未开启', 'Cache unavailable') :
    transfer ? (transfer.type === 'import' ? say('导入', 'Importing') : say('下载', 'Downloading')) + ' ' + progress + '%' :
    problem ? say('需要检查', 'Check settings') : !installed ? say('未安装模型', 'Set up') :
    phase === 'paused' ? say('已暂停', 'Paused') :
    active ? say('分析中 ', 'Indexing ') + (indexed + failed) + ' / ' + total :
    current && phase === 'done' ? say('已分析 ', 'Indexed ') + indexed + ' / ' + total : say('已就绪', 'Ready');
  const controls = (label, op, primary = false) => button(label, () => action(op),
    { className: primary ? 'phg-primary' : '', disabled: busy });
  const trigger = button(title + ' · ' + status, manage, { className: 'ps-link ph-sem-open', 'aria-haspopup': 'dialog' });
  return { state, trigger, manage, active, ready: !!(current && indexed && !transfer), refresh: () => refresh(n => n + 1),
    dialog: open && h('dialog', { className: 'ph-sem-dialog', ref: dialog, 'aria-label': title,
      onClose: () => setOpen(false) },
      row('phg-between', h('h2', null, title),
        button('×', () => dialog.current.close(), { className: 'phg-quiet', 'aria-label': t('close') })),
      h('p', null, say('在「全部照片」里输入“海边玩沙子”等画面描述，无需配置 AI。照片和搜索词只在本机处理。',
        'Find photos by scene in All photos, without configuring AI. Images and search terms stay on this device.')),
      h('section', null,
        row('phg-between', toggleControl(say('语义搜索与选片初筛', 'Semantic search and shortlisting'), busy === 'enable' || (busy !== 'disable' && enabled),
          value => action(value ? 'enable' : 'disable'), !!busy, 'ph-sem-toggle'), h('strong', { role: 'status' }, status)),
        h('p', null, say('安装后，本机会在后台分析授权目录的预览图，用于搜图、AI 初选和换片。关闭会停止分析，保留已建索引。',
          'After setup, local indexing powers search, AI shortlisting and replacements. Turning this off retains the index.')),
        !cache && h('p', { className: 'phg-warn' }, say('请在选择目录时开启本地缓存。', 'Enable local caching in the folder picker.')),
        (active || transfer) && h('progress', { value: transfer ? progress : indexed + failed, max: transfer ? 100 : total || 1 }),
        current && (failed > 0 || skipped > 0) && h('p', null, say('无预览 ' + skipped + ' 张 · 失败 ' + failed + ' 张',
          skipped + ' without previews · ' + failed + ' failed')),
        current && (active || phase === 'paused' || phase === 'error' || failed > 0) && (active ?
          controls(say('暂停分析', 'Pause'), 'pause') : controls(say('继续分析', 'Resume indexing'), 'resume'))),
      h('section', null,
        row('phg-between', h('strong', null, 'Chinese-CLIP ViT-B/16'), h('small', null, 'CPU · 720 MiB')),
        h('p', null, installed ? say('已安装 · 本机共缓存 ' + state.cached + ' 张照片的索引。', 'Installed · ' + state.cached + ' photos cached.') :
          say('仅点击下载后才会访问 Hugging Face。也可选择含 cn_clip_vision.onnx、cn_clip_text.onnx 和 vocab.txt 的目录。',
            'Download connects to Hugging Face. Offline import requires cn_clip_vision.onnx, cn_clip_text.onnx and vocab.txt in one folder.')),
        (error || problem) && h('p', { className: 'phg-error', role: 'alert' }, error || problem),
        transfer ? controls(say('取消安装', 'Cancel installation'), 'cancel') :
          enabled && cache && (!installed || problem) && row('ph-sem-actions',
            controls(say('下载并启用', 'Download and enable'), 'download', true),
            controls(say('导入本地模型', 'Import local model'), 'import'),
            button(say('粘贴路径', 'Paste path'), () => setManual(!manual), { disabled: busy, className: 'ps-link' })),
        manual && enabled && !transfer && row('ph-sem-actions',
          h('input', { value: path, maxLength: 1024, placeholder: say('模型文件夹的绝对路径', 'Absolute model folder path'),
            'aria-label': say('模型目录', 'Model folder'), onChange: e => setPath(e.target.value) }),
          button(say('导入', 'Import'), () => action('import', path), { disabled: busy || !path.trim() })),
        !transfer && (installed || state.cached > 0) && row('ph-sem-actions',
          state.cached > 0 && controls(say('清除语义索引', 'Clear semantic index'), 'clear'),
          installed && controls(say('移除模型', 'Remove model'), 'remove')),
        confirm && row('ph-sem-actions', h('p', null, confirm === 'remove' ?
          say('移除已安装的模型及全部语义索引，保留原片和任务。', 'Remove installed models and all embeddings? Photos and tasks are retained.') :
          say('清除当前配置下所有目录的语义索引，保留模型。', 'Clear embeddings for all folders in this profile? The model is retained.')),
          controls(say('确认操作', 'Confirm'), confirm), button(t('cancel'), () => setConfirm(''))))) };
}

// Search operates on IDs after existing date/camera/mark filters. Keep the
// relevance order when showing cards, navigating the viewer and shift-selecting.
function useSceneSearch(data, semantic, filtered, reset) {
  const [hit, setHit] = useState(null), [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const request = useRef(null);
  const zh = t('localeCode') === 'zh';
  function clear() {
    request.current?.abort();
    setHit(null);
    setBusy(false);
    setProblem('');
  }
  useEffect(() => {
    if (!semantic.ready) clear();
    return () => request.current?.abort();
  }, [semantic.ready, data.scanId]);
  async function search(value, referenceId) {
    if (!semantic.ready) return semantic.manage();
    const query = value.trim();
    if ((!referenceId && (!query || query.length > 200)) || busy) return;
    clear();
    reset();
    const controller = request.current = new AbortController();
    setBusy(true);
    try {
      const result = await callHost({ method: 'semanticSearch', query: referenceId ? undefined : query, referenceId, scanId: data.scanId,
        assetIds: filtered.rows.map(item => item.assetId) }, controller.signal);
      if (!controller.signal.aborted) setHit({ ...result, query });
    } catch (error) {
      if (!controller.signal.aborted) {
        setProblem(error.code === 'NO_REFERENCE' ? (zh ? '这张照片尚未完成本地分析。' : 'The reference is not indexed yet.') :
          error.code === 'FILE_CHANGED' ? (zh ? '原片有变化，请重新扫描。' : 'Source changed. Scan again.') :
          (zh ? '本地搜图失败，请检查模型和索引。' : 'Check the local model and index.'));
        semantic.refresh();
      }
    } finally { if (!controller.signal.aborted) setBusy(false); }
  }
  const shown = semantic.ready && hit;
  const result = useMemo(() => {
    if (!shown) return filtered;
    const byId = new Map(filtered.rows.map(item => [item.assetId, item]));
    const rows = shown.ids.map(id => byId.get(id)).filter(Boolean);
    const facts = queryPhotoIndex(rows);
    return { ...facts, rows, groups: [{ key: 'all', count: rows.length, assetIds: rows.map(r => r.assetId) }] };
  }, [shown, filtered]);
  const notice = problem ? h('p', { role: 'alert', className: 'phg-error' }, problem) : shown && row('phg-between ph-sem-hits',
    h('span', { role: 'status' }, zh ? '“' + shown.query + '” · 本机比较 ' + shown.compared + ' 张，按相关性显示前 ' + result.total + ' 张' :
      '“' + shown.query + '” · Compared ' + shown.compared + ' locally · Top ' + result.total + ' by relevance',
      shown.partial && (zh ? ' · 仅含搜索时已分析的照片，完成后可重新搜索' : ' · Partial index. Search again when ready.')),
    button(zh ? '退出搜图' : 'Clear search', () => { clear(); reset(); }, { className: 'ps-link' }));
  return { search, result, clear, busy, notice, shown };
}
