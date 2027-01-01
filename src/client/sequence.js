// Read-only proof of the last batch. Use the saved engine for both sides;
// the left image uses that target's own settings from just before the sync.
function SyncFrame({ base, tone, before, waiting, settled, sequence, say }) {
  const [status, setStatus] = useState(null);
  const [retry, setRetry] = useState(0);
  const heading = before ? say('同步前', 'Before sync') : say('同步后', 'After sync');
  return h('figure', { className: 'pe-proof-image', 'aria-busy': !status, 'aria-label': heading },
    h(EditFrame, { base, art: usesArt(base.engine), tone, frameKey: base.engine + JSON.stringify(tone),
      comparison: true, switching: !before, hold: waiting, retry, rendering: sequence.rendering,
      report: info => {
        setStatus(info);
        settled?.(!info.error);
      } }),
    !status && !before && h('div', { className: 'pe-loading-thumbnail', 'aria-hidden': true },
      sequence.thumbnail(base.assetId), h('span', null, say('原片缩略图', 'Original thumbnail'))),
    h('figcaption', null, heading, !status && say(' · 加载中…', ' · Loading…')),
    status?.error && h('div', { className: 'pe-failure', role: 'alert' }, h('p', null, status.error),
      button(say('重试', 'Retry'), () => { setStatus(null); setRetry(retry + 1); })));
}

function SyncReview({ sequence, task, move, close, say, word }) {
  const dialog = useRef(null);
  const ids = sequence.ids.filter(id => task.lastSync.ids.includes(id));
  const [index, setIndex] = useState(0), [compare, setCompare] = useState(false);
  const [seen, setSeen] = useState([]);
  const [displayed, setDisplayed] = useState(null);
  const id = ids[index], entry = task.photoEdits[id];
  const base = { method: 'photoEditImage', scanId: sequence.scanId, taskId: task.id,
    versionId: task.currentId, revision: task.revision, assetId: id, engine: entry.savedEngine ?? 'quick' };
  const title = say('检查同步', 'Review sync');
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  function step(delta) {
    setIndex(i => Math.max(0, Math.min(ids.length - 1, i + delta)));
  }
  return h('dialog', { ref: dialog, className: 'pe-proof', 'aria-label': title,
    onCancel: e => { e.preventDefault(); close(); },
    onKeyDown: e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      e.stopPropagation();
      step(e.key === 'ArrowLeft' ? -1 : 1);
    } },
    row('pe-proof-head', h('strong', null, title),
      h('span', { className: 'ps-note', role: 'status' }, say('已看 ', 'Viewed ') + seen.length + ' / ' + ids.length),
      button(compare ? say('只看同步后', 'After only') : say('对比同步前后', 'Compare'), () => setCompare(!compare),
        { 'aria-pressed': compare }),
      button(say('关闭', 'Close'), close, { className: 'ps-link' })),
    h('div', { className: 'pe-proof-stage', 'data-compare': compare || undefined },
      h(SyncFrame, { key: 'after-' + id, sequence, base, tone: photoSettings(entry.saved), say,
        settled: ok => {
          setDisplayed(id);
          if (ok) setSeen(old => old.includes(id) ? old : [...old, id]);
        } }),
      compare && h(SyncFrame, { key: 'before-' + id, sequence, base, tone: photoSettings(entry.savedBefore),
        before: true, waiting: displayed !== id, say })),
    h('div', { className: 'pe-proof-summary', 'aria-live': 'polite' },
      h('strong', { className: 'ps-clip', title: sequence.label(id) },
        say('第 ' + (sequence.ids.indexOf(id) + 1) + ' 张 · ', 'Photo ' + (sequence.ids.indexOf(id) + 1) + ' · '), sequence.label(id)),
      editChanges({ before: entry.savedBefore, adjustments: entry.saved }, say)),
    row('pe-proof-foot',
      button(word('prev', ''), () => step(-1), { 'aria-label': say('上一张', 'Previous photo'), disabled: !index }),
      h('span', null, (index + 1) + ' / ' + ids.length),
      button(word('following', ''), () => step(1), { 'aria-label': say('下一张', 'Next photo'), disabled: index === ids.length - 1 }),
      button(word('tune', say('修这张', 'Edit photo')), () => {
        // Close the modal before showing the editor's unsaved changes prompt.
        dialog.current.close();
        close();
        move(id);
      }, { className: 'phg-primary' })));
}

// Filmstrip buttons use the original library thumbnails. Saved/unsaved marks
// are derived from this task, independently of the library's manual flags.
function EditSequence({ sequence, task, values, dirty, hiddenDraft, disabled, ready, move, saveNext, say, word }) {
  const strip = useRef(null), dialog = useRef(null);
  const [selected, setSelected] = useState([]), [fields, setFields] = useState([]);
  const [showPicker, setShowPicker] = useState(false);
  const [review, setReview] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const { ids, index, label, eligible, thumbnail } = sequence;
  const current = ids[index], prior = ids[index - 1], next = ids[index + 1];
  const saved = id => !!task.photoEdits?.[id]?.saved;
  const targets = ids.filter(id => id !== current);
  const candidates = targets.filter(eligible), fresh = candidates.filter(id => !saved(id));
  const changedIds = selected.filter(id => fields.some(key => (task.photoEdits?.[id]?.saved?.[key] ?? 0) !== values[key]));
  const overwrite = changedIds.filter(saved).length;
  const undo = task.lastSync;
  const blockedUndo = undo?.ids.includes(current) && (dirty || hiddenDraft);
  const names = n => say(n + ' 张', n + (n === 1 ? ' photo' : ' photos'));
  const toggle = (list, key) => list.includes(key) ? list.filter(id => id !== key) : [...list, key];
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const shot = el.querySelector('[aria-current=true]');
    if (shot) el.scrollLeft = shot.offsetLeft - (el.clientWidth - shot.offsetWidth) / 2;
  }, [current]);
  const open = () => {
    setShowPicker(true);
    setSelected(fresh);
    setFields(PHOTO_CONTROLS.map(([key]) => key));
    setAttempted(false);
    dialog.current.showModal();
  };
  const apply = async () => {
    if (disabled || !ready || !changedIds.length) return;
    setAttempted(true);
    const done = await sequence.sync(changedIds, fields, overwrite > 0);
    if (done) dialog.current?.close();
  };
  const progress = say('已修 ' + ids.filter(saved).length + ' / ' + ids.length,
    ids.filter(saved).length + ' / ' + ids.length + ' edited');
  const targetLabel = say('选择同步照片', 'Select target photos');
  return h('div', { className: 'pe-sequence' },
    h('nav', { className: 'pe-film', 'aria-label': say('本组选片', 'Photos in this set') },
      button(word('prev', ''), () => move(prior), { className: 'ps-link', disabled: disabled || !prior,
        title: say('上一张 (←)', 'Previous (←)'), 'aria-label': say('上一张', 'Previous photo') }),
      h('div', { className: 'pe-film-list', ref: strip }, ids.map((id, i) => {
        const changed = id === current && (dirty || hiddenDraft);
        const synced = undo?.ids.includes(id);
        const state = changed ? say('待保存', 'Unsaved') : synced ? say('已同步', 'Synced') :
          saved(id) ? say('已修', 'Edited') : say('未修', 'Unedited');
        const name = (i + 1) + ' · ' + label(id) + ' · ' + state;
        return h('button', { type: 'button', key: id, className: 'pe-film-shot', disabled,
          'aria-current': id === current || undefined, 'aria-label': name, title: name, onClick: () => move(id) },
          h('span', { className: 'pe-film-image' }, thumbnail(id)),
          h('span', { className: 'pe-film-number' }, String(i + 1).padStart(2, '0')),
          (changed || saved(id)) && h('span', { className: 'pe-film-mark', 'data-dirty': changed },
            changed ? say('待保存', 'Edit') : synced ? say('同步', 'Sync') : word('check', '')));
      })),
      button(word('following', ''), () => move(next), { className: 'ps-link', disabled: disabled || !next,
        title: say('下一张 (→)', 'Next (→)'), 'aria-label': say('下一张', 'Next photo') })),
    row('pe-film-actions',
      h('span', { className: 'ps-note', role: 'status', title: say('按已保存的照片统计，胶片栏显示原片缩略图。', 'Saved edits only. The strip shows original thumbnails.') }, progress),
      undo && button(word('compare', say('检查同步', 'Review sync')), () => setReview(true), {
        disabled, 'aria-haspopup': 'dialog', title: say('只看刚才同步的照片，逐张对比变化', 'Review only the photos changed by the last sync') }),
      undo && button(say('撤销同步', 'Undo sync') + ' · ' + undo.ids.length, sequence.undo, {
        disabled: disabled || !!blockedUndo, className: 'ps-link',
        title: blockedUndo ? say('请先处理当前未保存的调整。', 'Resolve unsaved changes first.') :
          say('恢复上次同步前的效果', 'Restore settings before the last sync') }),
      button(say('同步调整', 'Sync edits'), open, { disabled: disabled || !ready || !candidates.length,
        title: candidates.length ? say('把当前参数应用到本组其他照片', 'Apply settings to this set') :
          say('本组其他照片暂无可用的显影方式', 'No other editable photos in this set') }),
      next && button(say('保存并下一张', 'Save & next'), saveNext, {
        disabled: disabled || !ready || !dirty, className: dirty && ready ? 'phg-primary' : 'phg-secondary',
        title: say('保存当前调整并打开下一张 (Ctrl / ⌘ + Shift + S)', 'Save changes and advance (Ctrl / ⌘ + Shift + S)') })),
    review && undo && h(SyncReview, { key: undo.id, sequence, task, move, close: () => setReview(false), say, word }),
    h('dialog', { className: 'pe-sync', ref: dialog, 'aria-label': say('同步调整', 'Sync edits'), onClose: () => setShowPicker(false),
      onCancel: e => { if (disabled) e.preventDefault(); } },
      showPicker && h('div', { className: 'pe-sync-body' },
        row('phg-between', h('h2', null, say('同步调整', 'Sync edits')), h('span', { className: 'ps-note' }, task.name)),
        h('p', null, say('使用第 ' + (index + 1) + ' 张的当前参数，只保存到本任务里勾选的照片。', 'Use settings from photo ' + (index + 1) + ' for the checked photos in this task only.')),
        dirty && h('p', { className: 'phg-warn' }, say('当前照片仍需单独保存。', 'Save the source photo separately.')),
        h('div', { className: 'pe-sync-fields' }, PHOTO_CONTROLS.map(([key, zh, en]) =>
          photoCheckbox(say(zh, en) + '  ' + (values[key] > 0 ? '+' : '') + values[key] + (key === 'exposure' ? ' EV' : ''),
            fields.includes(key), () => setFields(toggle(fields, key)), disabled, { key }))),
        row('phg-between pe-sync-tools', h('strong', null, targetLabel),
          row('', button(say('只选未修', 'Unedited'), () => setSelected(fresh), { disabled, className: 'ps-link' }),
            button(selected.length === candidates.length ? say('清空选择', 'Clear') : say('全选', 'All'),
              () => setSelected(selected.length === candidates.length ? [] : candidates), { disabled, className: 'ps-link' }))),
        h('div', { className: 'pe-sync-picks' }, targets.map(id => {
          const checked = selected.includes(id);
          const state = !eligible(id) ? say('无法显影', 'Unavailable') : saved(id) ? say('已修', 'Edited') : say('未修', 'Unedited');
          const number = String(ids.indexOf(id) + 1).padStart(2, '0');
          const name = number + ' · ' + label(id) + ' · ' + state;
          return h('button', { className: 'pe-sync-shot', type: 'button', key: id, disabled: disabled || !eligible(id),
            'aria-label': name, title: name, 'aria-pressed': checked, onClick: () => setSelected(toggle(selected, id)) },
            h('span', { className: 'pe-film-image' }, thumbnail(id), h('span', { className: 'pe-film-number' }, number)),
            h('span', { className: 'pe-sync-check' }, checked ? word('check', '') : null),
            h('span', { className: 'ps-clip' }, label(id)), h('small', null, state));
        }))),
      row('pe-sync-footer',
        h('div', { className: 'pe-sync-notes', role: 'status' },
          overwrite > 0 && h('p', { className: 'phg-warn' }, say('将覆盖 ' + names(overwrite) + '已修照片的所选参数。', 'Replaces selected controls on ' + names(overwrite) + ' already edited.')),
          !fields.length ? h('p', { className: 'phg-warn' }, say('请至少选择一项参数。', 'Select at least one control.')) :
            selected.length > changedIds.length && h('p', { className: 'ps-note' },
              say(names(selected.length - changedIds.length) + '参数相同，将自动跳过。', names(selected.length - changedIds.length) + ' unchanged, skipped.')),
          h('p', { className: 'ps-note' }, say('只保留最近一次同步。单独保存目标照片后不可整批撤销。', 'Only the last sync can be undone, until a target is saved.')),
          attempted && sequence.error && h('p', { className: 'phg-error', role: 'alert' }, sequence.error)),
        button(t('cancel'), () => dialog.current.close(), { disabled }),
        button(disabled ? say('同步中…', 'Syncing…') : say('同步到 ' + names(changedIds.length), 'Sync ' + names(changedIds.length)),
          apply, { className: 'phg-primary', disabled: disabled || !ready || !changedIds.length }))));
}
