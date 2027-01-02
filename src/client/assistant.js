// DSH Checkbox delivers a boolean. Keep that contract in older hosts too.
function photoCheckbox(label, checked, onChange, disabled = false, props = {}) {
  if (typeof primitives !== 'undefined' && primitives.Checkbox) {
    return h(primitives.Checkbox, { ...props, label, checked, disabled, onChange });
  }
  return h('label', props, h('input', { type: 'checkbox', checked, disabled,
    onChange: e => onChange(e.target.checked) }), label);
}

// The owner decides which words can be reused across tasks. Never infer a saved preference from a chat.
function usePhotoAssistant(settings, update, data, semantic = {}) {
  const zh = t('localeCode') === 'zh';
  const say = (cn, en) => zh ? cn : en;
  const [info, setInfo] = useState({});
  const [draft, setDraft] = useState(null);
  const [enabled, setEnabled] = useState(false);
  const [issue, setIssue] = useState('');
  const [saving, setSaving] = useState(false);
  const [waitForIndex, setWait] = useState(true);
  const [planner, setPlanner] = useState(true);
  const latest = useRef(null);
  function refresh() {
    latest.current?.abort();
    const controller = new AbortController();
    latest.current = controller;
    callHost({ method: 'modelStatus', scanId: data.scanId }, controller.signal).then(status => {
      if (!controller.signal.aborted) setInfo(status);
    }).catch(() => { if (!controller.signal.aborted) setInfo({ mode: 'failed' }); });
  }
  useEffect(() => { refresh(); return () => latest.current?.abort(); }, [settings, data.scanId]);
  const index = info.visualIndex;
  const known = useMemo(() => new Map(index?.entries), [index]);
  const previews = useMemo(() => new Set(data.index.filter(row => row.hasPreview).map(row => row.assetId)), [data.index]);
  function plan(ids, visual, direct) {
    if (!index || !visual || direct) return;
    return { model: index.model, uploadIds: ids.filter(id => previews.has(id) && !known.has(id)) };
  }
  function retrieval(ids, checked, mode, request, task, slot, fullRange = false) {
    if (!checked || !canAttach || mode === 'full' || data.scanId === 'sample' ||
        (!semantic.ready && !semantic.active) || !ids.some(id => previews.has(id))) return;
    const swapCap = slot != null && !fullRange ? (taskVersion(task)?.items.length ?? 0) + 24 : Infinity;
    if (ids.length <= Math.min(swapCap, mode === 'fine' ? DETAIL_LIMIT : QUICK_LIMIT)) return;
    const intent = selectionIntent(request || '', task?.goal || '', slot != null);
    if (intent.question) return;
    return { enabled: true, wait: !!semantic.active && waitForIndex,
      plan: intent.complex && planner, complex: intent.complex, cap: Math.min(swapCap, ids.length) };
  }
  const modes = { quick: say('快速选片', 'Quick'), fine: say('精细选片', 'Detailed'), full: say('全面审阅', 'All photos') };
  function reviewControl(mode, images, disabled, change) {
    return h('select', { className: 'ps-method', 'aria-label': say('选片方式', 'Review mode'),
      value: mode, disabled, onChange: e => change(e.target.value) },
      Object.entries(modes).map(([key, name]) =>
        h('option', { key, value: key, disabled: key === 'fine' && !images }, name)));
  }
  function coverage(c) {
    if (!c) return '';
    const scope = say('参与 ' + c.considered + ' / ' + c.total + ' 张', c.considered + '/' + c.total + ' considered');
    const extra = c.mode === 'fine' ? say('复核 ' + c.final + ' 张' + (c.expanded ? '，补看 ' + c.expanded + ' 张' : ''),
      'Reviewed ' + c.final + ', including ' + c.expanded + ' alternatives') : '';
    const local = c.semantic;
    const how = local && say('本地检索 ' + local.indexed + '/' + local.scope + ' 张', 'Local search ' + local.indexed + '/' + local.scope);
    const terms = local?.phrases?.join('、');
    return [modes[c.mode], how, scope, extra,
      local?.partial && say('使用部分索引', 'Partial index'),
      c.fallback && say('本轮使用常规初筛', 'Standard shortlist'),
      local?.planner === 'fallback' && say('已改用本地拆词', 'Local phrasing fallback'),
      terms && say('检索词 ', 'Queries: ') + terms].filter(Boolean).join(' · ');
  }
  // Use the same IDs, cache snapshot and limits as the request. A local
  // shortlist is not known until submission, so disclose an upper bound.
  function sharing(ids, checked, direct, mode, cap = ids.length) {
    const count = ids.filter(id => previews.has(id)).length;
    const { first, detail } = reviewLimits(mode, cap);
    const available = canAttach && count > 0;
    const visual = checked && available;
    const cached = index && !direct ? count - plan(ids, true, false).uploadIds.length : 0;
    const fresh = visual ? Math.min(first, count - cached) : 0;
    const extra = visual ? Math.min(detail, count) : 0;
    const limited = first > 0 && first < ids.length;
    let notice;
    if (!info.mode || missing) notice = labels[info.mode] || say('正在检查 AI 是否可用…', 'Checking AI availability…');
    else if (!ids.length) notice = say('没有可选照片，本次不会发送。', 'No matching photos. Nothing will be sent.');
    else if (!visual) notice = !canAttach ? labels[info.mode] :
      !count ? say('没有可用缩略图，AI 只能参考照片信息。', 'No previews. AI can use photo information only.') :
      say('只发送文字和照片信息，不发送图片或画面描述。', 'Only text and metadata. No images or visual descriptions.');
    else if (extra) {
      const initial = !first ? '' : fresh
        ? say('初选最多发送 ' + fresh + ' 张，', 'Up to ' + fresh + ' previews, then ')
        : say('初选沿用已有分析，', 'Using earlier analysis, then ');
      notice = initial + say('用' + (first ? '最多 ' : ' ') + extra + ' 张较大缩略图复核，不发送原图。',
        (first ? 'up to ' : '') + extra + ' larger previews for review. No originals.');
    } else if (!fresh) notice = say('AI 会参考已有分析，这次不发送图片。', 'AI will use previous descriptions. No images will be sent.');
    else if (limited) notice = say('本地先筛选，最多发送 ' + fresh + ' 张缩略图，不发送原图。',
      'Shortlisted locally. Up to ' + fresh + ' previews will be sent, no originals.');
    else if (cached) notice = say('已有 ' + cached + ' 张照片分析过了，只发送剩下 ' + fresh + ' 张的缩略图。',
      'Using ' + cached + ' previous descriptions. Only ' + fresh + ' more previews will be sent.');
    else notice = say('AI 会查看 ' + fresh + ' 张缩略图，不发送原图。', 'AI will see ' + fresh + ' previews, no originals.');
    const batches = index && !direct ? Math.ceil(fresh / index.batchSize) : 0;
    if (mode === 'full' && ids.length > AI_BATCH_SIZE && !missing)
      notice += say(' 全面审阅会分批调用模型，可能产生较高费用。', ' Multiple model calls may cost more.');
    if (enabled && saved && !missing) notice += say(' 已启用选片偏好。', ' Preferences enabled.');
    return { notice, available, visual, batches, first };
  }
  const labels = {
    failed: say('暂时无法连接 AI，请在选片设置里重试。', 'Cannot reach AI. Retry in settings.'),
    missing: say('未配置默认模型，可手动选片', 'No default model · manual selection available'),
    noAttachments: say('当前无法发送图片，AI 只能参考照片信息。', 'Image sharing unavailable. Metadata only.'),
    text: say('当前模型不支持看图，只发送文字和照片信息。', 'This model accepts text and metadata only.'),
    vision: say('支持看图', 'Image input supported'),
    unknown: say('未确认模型能否看图', 'Image input unknown'),
  };
  const missing = !info.mode || info.mode === 'missing' || info.mode === 'failed';
  const canAttach = !missing && !['noAttachments', 'text'].includes(info.mode);
  const saved = settings?.preference || '';
  async function save(text) {
    setSaving(true);
    try {
      await update({ preference: text });
      setDraft(null);
      setEnabled(!!text.trim());
    } catch (e) { setIssue(e.message); }
    finally { setSaving(false); }
  }
  const presets = [
    ['camera', say('保留相机原有色彩风格', 'Keep the camera color style')],
    ['natural', say('避免过度锐化和饱和', 'Avoid excessive sharpening and saturation')],
    ['highlights', say('优先保留高光细节', 'Protect highlight detail')],
  ];
  const profile = settings?.editPreferences;
  const preferenceText = profile?.enabled ? [
    ...presets.filter(([id]) => profile.presets?.includes(id)).map(([, label]) => label), profile.note,
  ].filter(Boolean).join(' · ') : '';
  const editing = {
    profile, presets, writable: !!settings && !!update, preference: preferenceText || undefined, model: info.model, mode: info.mode, refresh,
    async save(value) {
      const result = await update({ editPreferences: value });
      if (!result?.editPreferences) throw new Error(say('未能保存，请完全退出并重新打开 DSH 再试。', 'Not saved. Restart DSH and try again.'));
    },
  };
  // A lost description must never turn into an upload.
  function editInput(id, art, requested, permitted) {
    const options = [
      art && canAttach && ['render', say('当前效果', 'Current edit'), say('发送 1 张当前效果缩略图，不发原片。', 'One thumbnail of this edit. No original file.')],
      canAttach && previews.has(id) && ['original', say('原始照片', 'Original'), say('发送 1 张缩略图，来自原始照片。', 'One thumbnail of the original, not the edit.')],
      known.has(id) && previews.has(id) && ['description', say('已有分析', 'Saved analysis'), say('使用已有画面描述，不发图片。', 'Saved descriptions only. No image.')],
      ['text', say('仅文字和参数', 'Text and settings'), say('发送文字、照片信息和参数，不发图片。', 'Text, photo information and settings. No image.')],
    ].filter(Boolean);
    const initial = !permitted ? 'text' : known.has(id) ? 'description' : 'original';
    const [source, , notice] = options.find(([key]) => key === (requested || initial)) || options.at(-1);
    return { source, options, notice, withImages: source !== 'text', reviewRender: source === 'render',
      visualPlan: source === 'description' ? { model: index.model, uploadIds: [] } : undefined };
  }
  function referencePicker(input, change, disabled) {
    const label = say('AI 查看', 'AI sees');
    return h('label', { className: 'pe-source' },
      h('span', null, label),
      h('select', { value: input.source, disabled: disabled || input.options.length < 2,
        'aria-label': label, title: input.notice, onChange: e => change(e.target.value) },
        input.options.map(([value, text, hint]) => h('option', { key: value, value, title: hint }, text))));
  }
  function controls({ ids, checked, setChecked, direct, setDirect, mode, request, disabled, localSearch }) {
    const view = sharing(ids, checked, direct, mode, localSearch?.cap);
    if (localSearch && view.visual) {
      const info = semantic.active ? localSearch.wait ? say('等分析完成', 'Wait for indexing') : say('使用已有索引', 'Use partial index') :
        say('本地语义初筛', 'Local scene search');
      view.notice = info + (localSearch.plan ? say(' · 拆解要求另用 1 次纯文字调用', ' · 1 extra text-only planning call') : '') +
        say('。', '. ') + view.notice.replace(/^本地先筛选，/, '').replace(/^Shortlisted locally\. /, '');
    }
    const modelLabel = [info.model || say('DSH 默认模型', 'DSH default model'), labels[info.mode]].filter(Boolean).join(' · ');
    const hint = mode === 'fine' ? say('优先比较连拍中的细节。复核时可能再次发送已分析过的缩略图。', 'Compare details in bursts. Review can resend previews.')
      : mode === 'full' ? say('逐批查看所选范围内的全部照片，适合检查有没有漏选。', 'Review the entire selected range in batches.')
      : say('照片多时先在本机归组，AI 最多看 36 张候选。担心漏选可用全面审阅。', 'Review up to 36 local candidates. Use All photos for full coverage.');
    return h('details', { className: 'ps-assistant',
      onToggle: e => { if (e.currentTarget.open) e.currentTarget.scrollIntoView?.({ block: 'nearest' }); } },
      h('summary', { 'aria-label': say('选片设置', 'Selection settings'), 'aria-description': view.notice },
        h('span', { className: 'ps-notice', role: 'status' }, view.notice),
        h('span', { className: 'ps-settings-link' }, h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.7, strokeLinecap: 'round', 'aria-hidden': true },
          h('path', { d: 'M3 7h4m6 0h8M3 17h8m6 0h4' }), h('circle', { cx: 10, cy: 7, r: 3 }), h('circle', { cx: 14, cy: 17, r: 3 })),
          say('选片设置', 'Settings'))),
      h('div', { className: 'ps-settings-body' },
        photoCheckbox(say('允许 AI 查看照片', 'Allow visual review'), view.visual, setChecked,
          !view.available || disabled, { className: 'ps-privacy' }),
        h('p', null, say('关闭后只发送文字要求、文件名、拍摄信息和相关任务记录。', 'When off, send only text, filenames, metadata and relevant task history.')),
        localSearch && view.visual && h('div', { className: 'ps-cost' },
          h('p', null, say('本机从 ' + ids.length + ' 张内检索，初选最多 ' + view.first + ' 张。模型或索引不可用时改用常规初筛。',
            'Search ' + ids.length + ' locally, then review up to ' + view.first + '. Standard selection if unavailable.')),
          semantic.active && photoCheckbox(say('等待分析完成再选片', 'Wait for complete indexing'), waitForIndex, setWait, disabled),
          localSearch.complex && photoCheckbox(say('让 AI 拆解创作要求（仅要求和任务目标）', 'Plan with AI using the request and task goal only'), planner, setPlanner, disabled)),
        view.visual && index && view.first > 0 && h('div', null,
          photoCheckbox(say('本次重新看图', 'Review images directly this time'), !!direct, setDirect, disabled),
          h('p', null, direct ? say('跳过以往分析，本次也不保存新的画面描述。', 'Skip existing descriptions and do not save new ones.') :
            say('默认沿用已有分析，只为新照片生成描述。' + (index.temporary ? '样片描述仅本次有效。' : '描述保存在本机，其他任务也能用。'),
              'Reuse previous descriptions and analyze new photos only. ' + (index.temporary ? 'Sample descriptions last one session.' : 'Descriptions stay on this device for other tasks.')))),
        h('div', { className: 'ps-cost' }, h('strong', null, modes[mode]), h('p', null, hint),
          view.batches > 0 && h('p', null, say('生成画面描述最多调用模型 ' + view.batches + ' 次，选片还会另外调用模型。', 'Up to ' + view.batches + ' calls to describe images, plus selection.')),
          mode === 'full' && ids.length > AI_BATCH_SIZE && h('p', null, batchNotice(ids.length))),
        row('phg-between ps-model', h('span', null, modelLabel),
          button(say('重新检查模型', 'Check model again'), refresh, { className: 'ps-link', disabled })),
        row('ps-assistant-bar',
        saved && photoCheckbox(say('沿用我的偏好', 'Use my preferences'), enabled, setEnabled, disabled, { title: saved }),
        settings && button(say('选片偏好', 'Preferences'), () => { setIssue(''); setDraft(draft == null ? saved : null); },
          { className: 'ps-link', 'aria-expanded': draft != null, disabled: disabled || saving })),
      draft != null && h('div', { className: 'ps-preference' },
        h('textarea', { value: draft, maxLength: 600, rows: 3, disabled: saving,
          'aria-label': say('我的选片偏好', 'My preferences'),
          placeholder: say('例如，喜欢自然抓拍，背景尽量简洁，保留人物和环境的关系。', 'Prefer candid expressions and simple backgrounds.'),
          onChange: e => setDraft(e.target.value) }),
        h('small', null, say('保存在本机。勾选后，本图库各任务都会随请求发送这段偏好，优先按本次要求选片。', 'Saved locally. When enabled, all tasks in this album send this text with the request.')),
        row('', request?.trim() && button(say('加入这条要求', 'Add request'), () => setDraft([draft, request.trim()].filter(Boolean).join('\n').slice(0, 600)), { disabled: saving }),
          saved && button(say('清除偏好', 'Clear preferences'), () => save(''), { disabled: saving }),
          button(say('保存并启用', 'Save and use'), () => save(draft), { disabled: !draft.trim() || saving, className: 'phg-primary' })),
        issue && h('span', { role: 'alert' }, issue))));
  }
  return { controls, editing, editInput, referencePicker, reviewControl, coverage, refresh, plan, retrieval, semanticReady: semantic.ready, notes: known, indexed: !!index,
    preference: enabled ? saved : undefined, missing, canAttach };
}
