function useShootGroups(data, rows, marks, select) {
  const zh = t('localeCode') === 'zh';
  const say = (cn, en) => zh ? cn : en;
  const [mode, setMode] = useState('');
  const [progress, setProgress] = useState('');
  const [generation, setGeneration] = useState(0);
  const [issue, setIssue] = useState('');
  const features = useRef(new Map());
  const running = useRef(null);
  const modes = { event: say('拍摄事件', 'Events'), burst: say('连拍', 'Bursts'), similar: say('相似构图', 'Similar') };
  const results = useMemo(() => {
    if (!mode) return null;
    const grouped = groupShoot(rows, features.current, marks, mode);
    const representatives = new Set(grouped.groups.map(g => g.representative).filter(Boolean));
    return { ...grouped, badges: representatives };
  }, [mode, rows, marks, generation]);
  function stop() {
    running.current?.abort();
    running.current = null;
    setProgress('');
    setIssue('');
  }
  useEffect(() => () => running.current?.abort(), []);
  async function compare(source = rows, onReady) {
    stop();
    const controller = new AbortController();
    running.current = controller;
    const signal = controller.signal;
    const ids = source.filter(row => row.hasPreview && !features.current.has(row.assetId)).map(row => row.assetId);
    try {
      for (let i = 0; i < ids.length; i += 24) {
        const assetIds = ids.slice(i, i + 24);
        setProgress(say('本地比较 ', 'Comparing locally ') + i + ' / ' + ids.length);
        const reply = await callHost({ method: 'groupFeatures', scanId: data.scanId, assetIds }, signal);
        if (signal.aborted) return;
        assetIds.forEach((id, j) => features.current.set(id, reply.features[j]));
      }
      if (onReady && !signal.aborted) onReady(groupShoot(source, features.current, marks, 'similar').representatives);
    } catch (error) {
      if (!signal.aborted) setIssue(error.message);
    } finally {
      if (running.current === controller) {
        running.current = null;
        setProgress('');
        setGeneration(old => old + 1);
      }
    }
  }
  function change(next) {
    select([]);
    setMode(next);
    if (!next) stop();
    else if (!running.current) void compare();
  }
  function label(group) {
    if (group.key === 'single') return say('未归组', 'Other photos');
    const start = group.end?.replace('T', ' ').slice(0, 16);
    const finish = group.start?.slice(11, 16);
    const period = start && finish !== start.slice(11) ? start + ' – ' + finish : start;
    return [modes[mode] + ' ' + group.number, period || say('拍摄日期未知', 'Unknown date')].join(' · ');
  }
  function toolbar() {
    if (!mode) return null;
    const missing = rows.filter(row => row.hasPreview && !features.current.has(row.assetId)).length;
    return h('section', { className: 'ps-groups' },
      row('phg-between',
        row('phg-tabs', Object.entries(modes).map(([key, name]) => button(name, () => change(key), { key, 'aria-pressed': mode === key }))),
        progress ? row('', h('span', { role: 'status' }, progress), button(t('cancel'), stop))
          : row('', missing > 0 && button(say('继续比较', 'Resume'), () => compare()),
            button(say('选中代表图和单张', 'Select representatives + singles') + ' · ' + results.representatives.length,
              () => select(results.representatives), { disabled: !results.representatives.length }))),
      h('small', { className: issue ? 'phg-error' : 'phg-muted' }, issue ||
        (say('共 ', '') + results.totalGroups + say(' 组 · ', ' groups · ') +
        (mode === 'event' ? say('按拍摄间隔和画面变化分段', 'Based on time gaps and visual changes') :
          mode === 'burst' ? say('同相机相邻拍摄间隔不超过 2 秒', 'Same camera within 2 seconds') :
          say('比较相邻画面的构图和颜色', 'Nearby framing and color')) +
        say('。代表图优先参考标记，再看缩略图细节和曝光。只在本机处理。', '. Local only. Picks favor marks, detail and exposure.'))));
  }
  return { mode, change, results, label, toolbar, compare, stop, progress, issue };
}
