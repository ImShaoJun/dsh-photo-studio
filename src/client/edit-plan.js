// Automatic execution exists only in the mounted editor. Each RPC represents
// exactly one transition. A persisted plan never grants permission to resume.
function useEditPlan({ plan, assetId, version, revision, values, guided, allowed, ready, failed, pending, busy,
  planAction, cancelPlan, paused, say, same }) {
  const [run, setRun] = useState(null);
  const token = useRef(null), started = useRef(null);
  const active = plan?.versionId === version.id ? plan : null;
  const step = active?.steps[active.index];
  const reviewing = active?.state === 'review';
  const expected = reviewing ? step?.adjustments : step?.before;
  const aligned = !!expected && same(values, expected);
  const planning = busy === 'planPhoto';
  const locked = !!run || planning || busy === 'applyPhotoStep' || busy === 'reviewPhotoStep';
  const working = useRef(false);
  working.current = locked;

  function stop() {
    token.current = null;
    setRun(null);
    if (pending) cancelPlan(); else paused();
  }
  useEffect(() => () => {
    token.current = null;
    if (working.current) cancelPlan();
  }, []);

  function start(auto) {
    if (locked || !guided || !allowed || !aligned || pending || !ready) return;
    const id = {};
    token.current = id;
    setRun({ id, auto, assetId, revision, planId: active.id, index: active.index, state: active.state });
  }
  useEffect(() => {
    if (!run || pending || started.current === run) return;
    if (!guided || !allowed || failed || run.revision !== revision || active?.id !== run.planId ||
        active.index !== run.index || active.state !== run.state || !aligned) {
      setRun(null);
      return;
    }
    // Wait for the current and comparison canvases. Leave a brief pause
    // between steps so the photographer can inspect or stop the run.
    if (!ready) return;
    const timer = setTimeout(async () => {
      if (token.current !== run.id || started.current === run) return;
      started.current = run;
      const result = await planAction(reviewing ? 'reviewPhotoStep' : 'applyPhotoStep');
      if (token.current !== run.id) return;
      const next = result?.photoEdits?.[run.assetId]?.plan;
      if (!next || next.id !== active.id || next.state === 'done' || (reviewing && !run.auto)) {
        setRun(null);
        return;
      }
      setRun({ id: run.id, auto: run.auto, revision: result.revision, planId: next.id, assetId: run.assetId,
        index: next.index, state: next.state, subsequent: true });
    }, !run.subsequent ? 0 : reviewing ? 300 : 1100);
    return () => clearTimeout(timer);
  }, [run, pending, ready, allowed, guided, aligned, revision, failed]);
  const stepText = step ? (active.index + 1) + ' · ' + step.title + '　' : '';
  const status = planning ? say('AI 正在看图并制定方案…', 'Planning from the current preview…') :
    busy === 'applyPhotoStep' ? say('正在生成高清预览…', 'Preparing a detailed preview…') :
    busy === 'reviewPhotoStep' ? say('AI 正在复查实际效果…', 'Checking the new render…') :
    reviewing ? say('正在显示调整前后…', 'Showing the comparison…') : say('即将执行下一步…', 'Next step starting…');
  return { active, step, reviewing, expected, aligned, locked, status: planning ? status : stepText + status, start, stop };
}

function editChanges(change, say) {
  const value = n => (n > 0 ? '+' : '') + n;
  return h('div', { className: 'pe-diff' }, PHOTO_CONTROLS.map(([key, zh, en]) => {
    const from = change.before?.[key] ?? 0, to = change.adjustments?.[key] ?? 0;
    if (from === to) return null;
    return h('span', { key }, say(zh, en) + ' ' + value(from) + ' → ' + value(to) + (key === 'exposure' ? ' EV' : ''));
  }));
}

function editRevision(revision, say) {
  if (!revision || (!revision.previous.length && !revision.replacement)) return null;
  const previous = revision.previous.join(' · ');
  return h('small', null, revision.replacement ?
    previous ? say('复查后将「' + previous + '」改为「' + revision.replacement + '」。',
      'Changed ' + previous + ' to ' + revision.replacement + ' after review.') :
      say('复查后追加「' + revision.replacement + '」。', 'Added ' + revision.replacement + ' after review.') :
    say('已跳过「' + previous + '」。', 'Skipped ' + previous + '.'));
}

function EditPlan({ flow, say, canRun, applyView, locked, compareVersion, current, draft }) {
  const { active, reviewing, aligned, expected, start } = flow;
  if (!active) return null;
  const done = active.state === 'done';
  const next = active.index + 1;
  return h('section', { className: 'pe-plan' },
    row('phg-between', h('strong', null, say('修图方案', 'Edit plan')),
      h('span', { className: 'ps-note' }, done ? say('已结束', 'Finished') :
        say('第 ' + next + ' 步', 'Step ' + next) + ' / ' + active.steps.length)),
    h('p', { className: 'ps-note' }, active.request),
    h('p', null, active.summary),
    !done && !flow.locked && (!aligned ?
      row('phg-between', h('span', { className: 'ps-note' }, say('当前画面已变化，可从这里重新制定方案。', 'Preview changed. You can make a new plan.')),
        button(say('恢复方案进度', 'Resume preview'), () => applyView(expected, reviewing ? flow.step.before :
          active.steps[active.index - 1]?.before ?? active.initial), { disabled: locked })) :
      draft.trim() ? h('p', { className: 'ps-note' }, say('可以按新要求重做方案，已完成的版本会保留。', 'Replan to change direction. Existing edits stay available.')) :
      h('div', { className: 'pe-run' },
        row('', button(reviewing ? say('复查这一步', 'Review this step') : say('只做这一步', 'One step'),
          () => start(false), { disabled: !canRun }),
          button(say('自动完成并复查', 'Run and review'), () => start(true), { className: 'phg-primary', disabled: !canRun })),
        h('small', null, say('每步出图后复查一次。自动完成最多再发 ' + (3 - active.index) + ' 张缩略图，可暂停。',
          'One review per step. Auto sends up to ' + (3 - active.index) + ' more thumbnails. Pause anytime.')))),
    active.steps.map((change, i) => h('article', { className: 'pe-step', key: i, 'data-current': i === active.index },
      row('phg-between', h('strong', null, (i + 1) + ' · ' + change.title),
        change.id ? current(change) ? h('small', null, say('当前效果', 'Current edit')) :
          button(say('看对比', 'Compare'), () => compareVersion(change), { className: 'pe-version-action', disabled: locked }) :
          h('small', null, i === active.index ? say('待执行', 'Next') : say('未开始', 'Planned'))),
      h('p', null, change.reason), editChanges(change, say),
      h('p', { className: 'pe-focus' }, h('b', null, say('检查重点　', 'Check  ')), change.check),
      change.review && h('p', null, h('b', null, say('AI 复查　', 'Review  ')), change.review),
      editRevision(change.revision, say),
      change.id && !change.review && h('small', null, say('已出图，待复查', 'Rendered, awaiting review')))),
    done && h('small', null, active.stop === 'repeat' ? say('建议与已有版本重复，已停止。', 'Stopped at a repeated result.') :
      active.stop === 'limit' ? say('已达到三步上限，请人工检查效果。', 'Three-step limit reached. Check the result.') :
      say('本轮结束。满意后可保存调整，或输入新要求继续。', 'Finished. Save the edit or refine it further.')));
}
