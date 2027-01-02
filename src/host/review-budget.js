import { QUICK_LIMIT, DETAIL_LIMIT, MAX_SELECTION, taskVersion, reviewLimits } from '../shared/tasks.js';
import { groupShoot } from '../shared/grouping.js';
import { alternatives, retrieve, semanticPicks } from './semantic-selection.js';

// Collapse bursts first, then compare nearby burst representatives. A sharp
// alternate stays available for a more careful review, even if it lost locally.
export function localGroups(rows, features, task, withImages, relevance) {
  const byId = new Map(rows.map(r => [r.assetId, r]));
  const liked = new Set(task?.likedIds);
  const tried = new Set(task?.versions.flatMap(v => v.items.map(p => p.assetId)));
  const weight = row => (withImages && !row.hasPreview ? -20000 : 0) +
    (liked.has(row.assetId) ? 6000 : 0) + ({ keep: 4000, candidate: 2000, reject: -8000 }[row.mark] || 0) -
    (tried.has(row.assetId) ? 500 : 0) + (features.get(row.assetId)?.score ?? -100);
  const score = new Map(rows.map(row => [row.assetId, weight(row)]));
  const order = (a, b) => score.get(b.assetId) - score.get(a.assetId);
  // Apply semantic evidence to every frame before selecting a representative.
  // Keep explicit human preferences dominant, and quality as a tie breaker.
  const adjusted = row => score.get(row.assetId) + (relevance?.get(row.assetId) ?? 0) * 850;
  const withinGroup = relevance?.size ? (a, b) => adjusted(b) - adjusted(a) : order;
  const sorted = [...rows].sort((a, b) => (b.capturedAt || '').localeCompare(a.capturedAt || '') || a.name.localeCompare(b.name));
  function clusters(input, mode) {
    const map = new Map();
    for (const group of groupShoot(input, features, {}, mode).groups) {
      if (group.key === 'single') continue;
      for (const id of group.assetIds) map.set(id, group.assetIds[0]);
    }
    const bins = new Map();
    for (const row of input) {
      const id = map.get(row.assetId) ?? row.assetId;
      if (!bins.has(id)) bins.set(id, []);
      bins.get(id).push(byId.get(row.assetId));
    }
    return [...bins.values()].map(group => group.sort(withinGroup));
  }
  const bursts = clusters(sorted, 'burst');
  const members = new Map(bursts.map(group => [group[0].assetId, group]));
  const groups = clusters(bursts.map(g => g[0]), 'similar')
    .map(group => group.flatMap(row => members.get(row.assetId)).sort(withinGroup));
  return { groups, order, score };
}

function desiredCount({ task, request }) {
  if (task) return task.count;
  const token = request?.match(/([0-9]{1,2}|[一二三四五六七八九十两]{1,2})\s*张/)?.[1];
  const number = token === '两' ? 2 : Number(token) || ' 一二三四五六七八九十'.indexOf(token);
  return number >= 1 && number <= MAX_SELECTION ? number : MAX_SELECTION;
}

function representatives(rows, groups, required, score, order, target) {
  const picked = new Set(required);
  const leaders = groups.map(g => g[0]).filter(r => !picked.has(r.assetId));
  const add = row => { if (picked.size < QUICK_LIMIT) picked.add(row.assetId); };
  // Keep explicit preferences, then sample the best candidate in each
  // chronological interval so a single event cannot crowd out an entire shoot.
  const prefer = leaders.filter(row => score.get(row.assetId) >= 1000);
  if (prefer.length <= QUICK_LIMIT - picked.size) prefer.forEach(add);
  const rest = leaders.filter(row => !picked.has(row.assetId) && score.get(row.assetId) > -7000);
  const slots = Math.min(QUICK_LIMIT - picked.size, rest.length);
  for (let i = 0; i < slots; i++) {
    const bin = rest.slice(Math.floor(i * rest.length / slots), Math.floor((i + 1) * rest.length / slots));
    add(bin.sort(order)[0]);
  }
  // Keep enough alternatives for a requested set or a replacement, even
  // when every frame belongs to the same burst.
  for (const row of [...rows].sort(order)) {
    if (picked.size >= target) break;
    add(row);
  }
  return rows.filter(row => picked.has(row.assetId));
}

function expand(first, members, priorities, required) {
  if (!Array.isArray(priorities) || !priorities.length || priorities.length > Math.min(12, first.length) ||
      new Set(priorities).size !== priorities.length ||
      priorities.some(n => !Number.isInteger(n) || n < 1 || n > first.length)) {
    throw new Error('AI 返回的重点组编号无效，未展开其他照片。请重试。');
  }
  const selected = new Set(required);
  const priority = priorities.map(n => first[n - 1]);
  const add = row => { if (selected.size < DETAIL_LIMIT) selected.add(row.assetId); };
  priority.forEach(add);
  const bins = [...new Set(priority.map(row => members.get(row.assetId)))];
  // Round-robin across the chosen groups instead of exhausting the first burst.
  for (let i = 0; selected.size < DETAIL_LIMIT && bins.some(bin => i < bin.length); i++) {
    for (const bin of bins) if (bin[i]?.hasPreview) add(bin[i]);
  }
  first.forEach(add);
  return selected;
}

export function createReviewRunner({ visualIndex, readFeatures, focusPhotos, modelKey, marksFor, semantic, planSelection }) {
  return async function review(album, plan, options, decide) {
    const { signal, task, onProgress, withImages, localSearch, fallbackIds } = options;
    let rows = options.rows;
    const mode = options.reviewMode ?? 'quick';
    if (!['quick', 'fine', 'full'].includes(mode)) throw new Error('请选择有效的选片方式。');
    if (mode === 'fine' && !withImages) throw new Error('精细选片需要查看缩略图。');
    const current = taskVersion(task);
    const required = new Set(current?.items.map(item => item.assetId));
    const route = modelKey?.();
    if (plan && withImages && plan.model !== route) {
      throw Object.assign(new Error('模型已切换，请刷新并重新核对选片范围。'), { code: 'STALE_ANALYSIS' });
    }
    const guard = () => {
      signal.throwIfAborted();
      if (route && modelKey() !== route) throw new Error('模型已切换，请重新核对选片范围。');
    };
    const eligible = localSearch && semantic && withImages === true && !options.demo && !options.discussing &&
      mode !== 'full' && (rows.length > (mode === 'fine' ? DETAIL_LIMIT : QUICK_LIMIT) || fallbackIds);
    let retrieval;
    if (eligible) {
      guard();
      try { retrieval = await retrieve(semantic, planSelection, album, options, guard); }
      catch (error) {
        guard();
        if (error.name === 'AbortError') throw error;
        // Missing or damaged local resources cannot expand the upload budget.
      }
      guard();
    }
    const marks = task && !options.demo && mode !== 'full' && (eligible || rows.length > DETAIL_LIMIT) ? await marksFor(album) : {};
    if (retrieval) {
      rows = rows.map(row => ({ ...row, mark: row.mark ?? marks[row.assetId] }))
        .filter(row => row.mark !== 'reject' || required.has(row.assetId));
      if (!rows.length) throw new Error('没有可选的照片，请检查「不选」标记。');
    }
    if (fallbackIds) {
      const picked = current.items.map(item => item.assetId);
      const allowed = new Set(picked);
      if (retrieval) {
        for (const row of alternatives(rows, picked[options.slot], required, retrieval, 24, task)) allowed.add(row.assetId);
      }
      // Keep unindexed alternatives eligible without undoing a deliberate
      // request for a different scene by adding the same frames back.
      for (const id of fallbackIds) {
        if (allowed.size >= picked.length + 24) break;
        if (retrieval?.strategy !== 'different' || !retrieval.photos.has(id)) allowed.add(id);
      }
      rows = rows.filter(row => allowed.has(row.assetId));
      if (rows.length <= picked.length) throw new Error('没有符合当前条件的备选照片。');
    }
    const limits = reviewLimits(mode, rows.length);
    const needsFocus = mode === 'fine' && limits.first > 0;
    let first = rows, final = rows, groups, expanded = 0, report;
    if (mode !== 'full' && (rows.length > QUICK_LIMIT || needsFocus)) {
      const source = rows.map(row => ({ ...row, mark: row.mark ?? marks[row.assetId] }));
      const features = new Map();
      if (withImages) {
        const candidates = source.filter(row => row.hasPreview);
        for (let i = 0; i < candidates.length; i += 24) {
          signal.throwIfAborted();
          onProgress?.({ stage: 'local', batch: i / 24 + 1, batches: Math.ceil(candidates.length / 24) });
          const chunk = candidates.slice(i, i + 24);
          const values = await readFeatures(album, chunk, signal);
          chunk.forEach((row, j) => {
            if (values[j]) features.set(row.assetId, values[j]);
            else row.hasPreview = false;
          });
        }
      }
      signal.throwIfAborted();
      if (withImages && !features.size) throw new Error('范围内的缩略图无法读取，请检查文件或改用索引。');
      const local = localGroups(source, features, task, withImages, retrieval?.relevance);
      groups = local.groups;
      const goal = Math.max(desiredCount(options), required.size + 1);
      first = retrieval ? semanticPicks(source, groups, required, local, retrieval, goal)
        : representatives(source, groups, required, local.score, local.order, goal);
    }
    guard();
    const subset = candidates => ({
      ...options, rows: candidates, sampled: options.sampled || candidates.length !== options.rows.length,
      sourceCount: options.rows.length,
    });
    if (mode !== 'fine') {
      final = first;
      report = await visualIndex.run(album, plan, subset(first), decide);
    } else {
      let focus;
      if (needsFocus) {
        const members = new Map();
        for (const group of groups) for (const row of group) members.set(row.assetId, group);
        onProgress?.({ stage: 'focus' });
        focus = await visualIndex.run(album, plan, subset(first), input => focusPhotos({
          ...input, sizes: first.map(row => members.get(row.assetId).length),
        }));
        guard();
        const selected = expand(first, members, focus.priorities, required);
        final = groups.flat().filter(row => selected.has(row.assetId));
        const firstIds = new Set(first.map(row => row.assetId));
        expanded = final.filter(row => !firstIds.has(row.assetId)).length;
      } else first = [];
      onProgress?.({ stage: 'detail' });
      report = await decide({ ...subset(final), detailed: true });
      if (focus) {
        report = { ...report, inspected: report.inspected + focus.inspected, reused: focus.reused };
      }
    }
    guard();
    const allowed = new Set(final.map(row => row.assetId));
    if (!options.discussing && final.length < options.rows.length && report.items?.some(item => !allowed.has(item?.assetId))) {
      throw Object.assign(new Error('AI 选择了本轮候选之外的照片。'), { code: 'INVALID_TASK' });
    }
    const review = { mode, total: rows.length, first: first.length, final: final.length,
      expanded, groups: groups?.length, considered: first.length ? first.length + expanded : final.length };
    if (retrieval) {
      review.semantic = { ...retrieval.summary, candidates: first.map(row => row.assetId),
        ...(mode === 'fine' && { detail: final.map(row => row.assetId) }) };
    }
    else if (eligible) review.fallback = true;
    return { ...report, review, shortlist: report.shortlist ?? (final.length < options.rows.length ? [...allowed] : undefined) };
  };
}
