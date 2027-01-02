// One album, one brief. Only a deliberate submit may start a model request.
function projectHome({ state, album, title, tasks, taskEntry, frame, go, begin, pickSingle, assistant, data, say, count, word }) {
  const { brief, editBrief, analysis, offered, imageCount, scopeRows, dates, rangeOpen, setRangeOpen } = state;
  const asking = analysis?.state === 'running';
  const busy = asking || !!state.progress;
  const datesInAlbum = album.flatMap(row => row.capturedAt ? [row.capturedAt.slice(0, 10)] : []).sort();
  const period = [...new Set([datesInAlbum[0], datesInAlbum.at(-1)])].filter(Boolean).join(' – ');
  const scope = new Set(offered);
  const previews = album.filter(row => row.hasPreview && (!offered.length || scope.has(row.assetId)));
  const cover = previews[Math.floor(previews.length / 2)];
  const candidates = state.rawOnly ? briefScope(album, state.pool, dates, false) : scopeRows;
  const dated = dates && dates.start.slice(0, 4) + '年' + Number(dates.start.slice(5)) +
    (dates.start === dates.end ? '' : '至' + Number(dates.end.slice(5))) + '月，';
  const available = candidates.length, raws = candidates.filter(hasRaw).length;
  const post = Math.min(3, available), story = Math.min(6, available), raw = Math.min(2, raws);
  const examples = [
    [say('发朋友圈', 'Social post'), say('挑 ' + post + ' 张发朋友圈，尽量选自然生动的画面。', 'Pick ' + count(post) + ' for a post, with natural moments.')],
    [say('做一组故事', 'Photo story'), say('选 ' + story + ' 张组成一个故事，按开场、过程和结尾排列。', 'Pick ' + count(story) + ' to tell a story with a beginning, middle and end.')],
    [say('挑 RAW 精修', 'RAW shortlist'), say('选 ' + raw + ' 张值得精修的 RAW，说明构图和光线上的潜力。', 'Choose ' + count(raw) + ' with RAW files worth editing. Explain the potential.')],
  ];
  const selectAlbum = () => go('library');
  const done = tasks.filter(task => !task.stale && !task.direct && task.confirmedId).length;
  const dateLabel = dates && [...new Set([dates.start, dates.end])].join(' – ');
  const sourceLabel = [state.pool && say('已选', 'Selected'), dateLabel, state.rawOnly && say('仅 RAW', 'RAW only'),
    state.representatives && say('代表图', 'Grouped'), say(offered.length + ' 张照片', count(offered.length))].filter(Boolean).join(' · ');
  return h('div', { className: 'ph-home' },
    h('section', { className: 'ph-intro' },
      cover && button(frame(cover.assetId, 'ph-film-photo', null, false), selectAlbum,
        { className: 'ph-film-button', 'aria-label': say('浏览这组照片', 'Browse this shoot') }),
      h('div', { className: 'ph-ask' },
      row('phg-between ph-album-title',
        h('h1', { title }, title),
        row('ph-access', button(word('photos', t('all')), selectAlbum, { className: 'ps-link' }),
          button(word('tune', say('只修一张', 'Edit one photo')), pickSingle, { disabled: busy || !album.length, className: 'ps-link' }))),
      h('div', { className: 'ph-dates' }, [count(album.length), period].filter(Boolean).join('   ·   ')),
      data.truncated && h('small', { className: 'phg-warn' }, t('sampleLimit')),
      row('phg-between ph-purpose',
        h('h2', null, say('新建选片', 'New set')),
        row('ph-examples', examples.map(([label, example], i) => button(label, e => {
          editBrief((dated || '') + example);
          if (state.rawOnly !== (i === 2)) state.toggleRAW();
          e?.currentTarget?.closest('.ph-ask')?.querySelector('.ph-brief textarea')?.focus();
        }, { key: label, disabled: busy || !available || (i === 2 && !raws) || (i === 1 && story < 2),
          title: i === 2 && !raws ? say('所选范围里没有 RAW', 'No RAW files in this selection') : example,
          'aria-pressed': brief === (dated || '') + example && state.rawOnly === (i === 2) })))),
      h('div', { className: 'ph-brief' },
        h('textarea', { rows: 1, value: brief, maxLength: 1000, disabled: busy,
          'aria-label': say('创作要求', 'Creative brief'),
          placeholder: say('例如，挑 3 张自然抓拍，背景干净些', 'Pick three candid shots with simple backgrounds'),
          onChange: e => editBrief(e.target.value),
          onKeyDown: e => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent?.isComposing) { e.preventDefault(); void state.startAgent(); }
          } }),
        row('phg-between ph-submit',
          row('ph-pool',
            button(word('photos', sourceLabel), () => setRangeOpen(!rangeOpen), {
              className: 'ps-link ph-range-trigger', 'aria-expanded': rangeOpen,
              title: say('调整选片范围', 'Adjust selection'), disabled: busy }),
            assistant.reviewControl(state.reviewMode, assistant.canAttach && state.withImages && imageCount > 0, busy, state.setReviewChoice)),
          row('ph-brief-actions',
            busy ? button(t('cancel'), asking ? state.cancel : state.stop) :
              button(say('自己选片', 'Choose manually'), () => begin(state), { className: assistant.missing ? 'phg-primary' : 'ps-link', disabled: !offered.length }),
            button(word(null, t('agent')), state.startAgent, { className: 'phg-primary',
              title: brief.trim() ? say('按 Ctrl + Enter 提交', 'Press Ctrl + Enter to submit') :
                say('写下要求，或点下方示例', 'Enter a brief or pick an example below'),
              disabled: busy || assistant.missing || !offered.length || !brief.trim() })))),
      rangeOpen && row('ph-scope-actions',
        button(say('浏览照片', 'Browse photos'), selectAlbum, { className: 'ps-link', disabled: busy }),
        state.pool && button(say('恢复全部', 'Reset'), () => state.resetScope(null), { className: 'ps-link', disabled: busy }),
        dateLabel && button(dateLabel + ' ×', state.clearDates, { title: say('取消日期限制', 'Remove dates'), disabled: busy }),
        photoCheckbox(say('仅 RAW', 'RAW only'), state.rawOnly, state.toggleRAW, busy),
        state.representatives ? button(say('取消相似筛选', 'Undo grouping') + ' · ' + count(scopeRows.length), state.restore,
          { className: 'ps-link', disabled: busy }) :
          scopeRows.length > 1 && button(say('相似画面各留一张', 'One per similar group'), state.group, { className: 'ps-link', disabled: busy })),
      assistant.controls({ ids: offered, checked: state.withImages, setChecked: state.setWithImages,
        localSearch: assistant.retrieval?.(offered, state.withImages, state.reviewMode, brief),
        direct: state.direct, setDirect: state.setDirect, mode: state.reviewMode, request: brief, disabled: busy })),
      !offered.length && row('phg-warn', say('这个范围没有照片。', 'No photos match.'),
        !rangeOpen && dates && button(say('取消日期限制', 'Clear dates'), state.clearDates),
        state.rawOnly && button(say('不限 RAW', 'All file types'), state.toggleRAW),
        !rangeOpen && state.pool && button(say('恢复全部', 'Reset'), () => state.resetScope(null))),
      state.progress && h('p', { role: 'status', className: 'phg-message' }, state.progress),
      state.issue && h('p', { role: 'alert', className: 'phg-error' }, state.issue),
      analysis && analysis.state !== 'task' && h('section', { className: 'phg-analysis', 'aria-label': t('analysis') },
        row('phg-between', h('strong', null, t('analysis')), !asking && button(t('close'), state.dismiss, { className: 'ps-link' })),
        h('p', { className: 'phg-muted' }, analysis.request),
        h('p', { role: analysis.state === 'error' ? 'alert' : 'status', className: 'phg-answer' },
          asking ? analysis.progress || t('analyzing') : analysis.state === 'error' ? analysis.message :
            analysis.state === 'stopped' ? t('stopped') : analysis.summary),
        analysis.state === 'done' && h('small', null, assistant.coverage(analysis.coverage) || count(analysis.count)))),
    tasks.length > 0 && h('section', { className: 'ph-projects' },
      row('phg-between', h('h2', null, data.scanId === 'sample' ? say('示例任务', 'Sample projects') : say('本目录的任务', 'Projects in this folder')),
        h('small', null, say(tasks.length + ' 个任务 · ' + done + ' 组已确认', tasks.length + ' projects · ' + done + ' sets confirmed'))),
      h('div', { className: 'ph-project-list' }, tasks.map(taskEntry))));
}
