import { selectionIntent } from '../shared/selection-intent.js';
import { groupShoot } from '../shared/grouping.js';
import { QUICK_LIMIT, taskVersion } from '../shared/tasks.js';
import { cosine } from './semantic-index.js';

// The planner can supply phrases and relative weights only. A malformed plan
// must never be interpreted as a list of photo IDs, permissions or budgets.
function parseQueries(value) {
  const entries = value?.queries;
  if (!Array.isArray(entries) || !entries.length || entries.length > 6) return;
  const result = new Map();
  for (const item of entries) {
    if (typeof item?.text !== 'string' || !item.text.trim() || item.text.length > 64 ||
        /[\x00-\x1f]/.test(item.text) || !Number.isFinite(item.weight) || item.weight < 0.1 || item.weight > 1) return;
    result.set(item.text.trim(), Math.max(result.get(item.text.trim()) ?? 0, item.weight));
  }
  return [...result].map(([text, weight]) => ({ text, weight })).sort((a, b) => b.weight - a.weight);
}

export async function retrieve(semantic, planSelection, album, options, guard) {
  const { rows, request, task, slot, signal, onProgress, localSearch } = options;
  const goal = task?.goal ?? '';
  const intent = selectionIntent(request, goal, slot != null);
  if (intent.question) return;
  if (localSearch.wait) onProgress?.({ stage: 'index' });
  const snapshot = await semantic.snapshot(album, rows, signal, localSearch.wait === true);
  if (!snapshot) return;
  guard();
  const { photos } = snapshot;
  let queries = intent.queries, planner = 'local';
  if (localSearch.plan === true && intent.complex && planSelection) {
    onProgress?.({ stage: 'intent' });
    planner = 'fallback';
    try {
      const planned = parseQueries(await planSelection({ request, goal, signal: snapshot.signal }));
      if (planned) { queries = planned; planner = 'model'; }
    } catch { /* No retries. Keep the local phrases on service/format errors. */ }
    snapshot.signal.throwIfAborted();
    guard();
  }
  onProgress?.({ stage: 'semantic' });
  const channels = [];
  const relevance = new Map();
  for (const { text, weight } of queries) {
    const query = await snapshot.encode(text);
    const values = new Map();
    for (const [id, vector] of photos) {
      const similarity = cosine(vector, query);
      values.set(id, similarity);
      relevance.set(id, Math.max(relevance.get(id) ?? -1, similarity - (1 - weight) * 0.08));
    }
    channels.push({ weight, values });
  }
  const current = taskVersion(task)?.items.map(item => item.assetId) ?? [];
  snapshot.signal.throwIfAborted();
  return { photos, channels, relevance, current, strategy: intent.strategy,
    summary: { indexed: photos.size, scope: rows.length, partial: snapshot.partial, strategy: intent.strategy,
      planner, phrases: queries.map(q => q.text) } };
}

function closest(vector, references) {
  let best = 0;
  for (const reference of references) best = Math.max(best, cosine(vector, reference));
  return best;
}

// Find the actual sequence, not just any shots made near the anchor time.
function burst(rows, target) {
  const sorted = rows.slice().sort((a, b) => (a.capturedAt || '').localeCompare(b.capturedAt || ''));
  const group = groupShoot(sorted, new Map(), {}, 'burst').groups
    .find(g => g.key !== 'single' && g.assetIds.includes(target));
  return new Set(group?.assetIds);
}

// Shared by the manual alternatives tabs and the default one-slot AI search.
// The source is the task, never the entire album. No result is a current pick.
export function alternatives(rows, target, excluded, retrieval, limit = 24, task) {
  const { photos, strategy, relevance = new Map() } = retrieval;
  const anchor = photos.get(target);
  const sequence = burst(rows, target);
  const references = [...excluded].map(id => photos.get(id)).filter(Boolean);
  const liked = new Set(task?.likedIds);
  const tried = new Set(task?.versions.flatMap(v => v.items.map(p => p.assetId)));
  const candidates = [];
  for (const row of rows) {
    const id = row.assetId;
    if (!row.hasPreview || excluded.has(id) || id === target || row.mark === 'reject') continue;
    const vector = photos.get(id);
    const same = sequence.has(id);
    if (!vector && !same) continue;
    const visual = anchor && vector ? cosine(anchor, vector) : 0;
    const match = relevance.get(id) ?? 0;
    const novelty = strategy === 'different' && vector ? 1 - closest(vector, references) : 0;
    let score = strategy === 'different' ? novelty * 0.55 + match :
      strategy === 'subject' ? match + visual * 0.05 : visual * 0.65 + match * 0.35;
    if (task) score += (liked.has(id) ? 0.05 : 0) + (row.mark === 'keep' ? 0.03 : 0) - (tried.has(id) ? 0.04 : 0);
    candidates.push({ row, score, same });
  }
  candidates.sort((a, b) => b.score - a.score);
  const ordered = candidates.filter(c => c.same);
  if (!task && strategy === 'burst') return ordered.slice(0, limit).map(c => c.row);
  const reserve = strategy === 'burst' ? limit : strategy === 'similar' ? Math.min(8, limit) : 0;
  const selected = new Set(ordered.slice(0, reserve));
  const distinct = [...references];
  for (const item of candidates) {
    if (selected.size === limit) break;
    if (strategy === 'different') {
      const vector = photos.get(item.row.assetId);
      if (!vector || closest(vector, distinct) > 0.94) continue;
      distinct.push(vector);
    }
    selected.add(item);
  }
  return [...selected].map(c => c.row);
}

// Use a weighted round-robin over separately ranked subjects so a dominant
// scene cannot monopolize the sample. A second pass can fill duplicate slots
// when there is too little diversity (e.g. one continuous burst).
export function semanticPicks(rows, groups, required, local, retrieval, goal) {
  const { photos, channels } = retrieval;
  const picked = new Set(required);
  const chosenVectors = [...required].map(id => photos.get(id)).filter(Boolean);
  const remaining = QUICK_LIMIT - picked.size;
  const leaders = groups.map(group => group[0]).filter(row => row.hasPreview && !picked.has(row.assetId));
  const add = (row, protect = false) => {
    if (!row || picked.size >= QUICK_LIMIT || picked.has(row.assetId)) return false;
    const vector = photos.get(row.assetId);
    if (!protect && vector && closest(vector, chosenVectors) > 0.94) return false;
    picked.add(row.assetId);
    if (vector) chosenVectors.push(vector);
    return true;
  };
  const counts = {};
  const count = (key, before) => { counts[key] = picked.size - before; };
  const preference = leaders.filter(row => local.score.get(row.assetId) >= 1000).sort(local.order);
  const reserve = Math.min(preference.length, Math.ceil(remaining / 12));
  for (const row of preference.slice(0, reserve)) add(row, true);
  count('preferred', required.size);
  const before = picked.size;
  const eligible = leaders.filter(row => photos.has(row.assetId));
  const lists = channels.map(({ weight, values }) => {
    const ranked = eligible.slice().sort((a, b) => {
      const delta = values.get(b.assetId) - values.get(a.assetId);
      return delta || local.order(a, b);
    });
    return { ranked, weight, used: 0, pos: 0 };
  });
  const unindexed = leaders.filter(r => !photos.has(r.assetId));
  const quota = Math.min(Math.round(remaining * 2 / 3),
    Math.ceil(remaining * eligible.length / Math.max(1, leaders.length)));
  while (picked.size - before < quota) {
    const lane = lists.filter(l => l.pos < l.ranked.length)
      .sort((a, b) => a.used / a.weight - b.used / b.weight || b.weight - a.weight)[0];
    if (!lane) break;
    if (add(lane.ranked[lane.pos++])) lane.used++;
  }
  count('semantic', before);
  const spread = (pool, slots) => {
    const rest = pool.filter(r => !picked.has(r.assetId));
    const n = Math.min(rest.length, slots);
    for (let i = 0; i < n; i++) {
      const bin = rest.slice(Math.floor(i * rest.length / n), Math.floor((i + 1) * rest.length / n));
      bin.sort(local.order).some(row => add(row));
    }
  };
  const spreadStart = picked.size;
  if (unindexed.length) spread(unindexed, Math.ceil(remaining * unindexed.length / Math.max(1, leaders.length)));
  spread(leaders, Math.min(QUICK_LIMIT - picked.size, Math.round(remaining / 6)));
  count('spread', spreadStart);
  const qualityStart = picked.size;
  for (const row of [...leaders].sort(local.order)) {
    if (picked.size === QUICK_LIMIT) break;
    add(row);
  }
  count('quality', qualityStart);
  const fillStart = picked.size;
  for (const row of [...leaders].sort(local.order)) {
    if (picked.size === QUICK_LIMIT) break;
    add(row, true);
  }
  // All remaining frames may belong to groups already represented. Keep
  // enough options for the requested count even when only one group exists.
  for (const row of rows.slice().sort(local.order)) {
    if (picked.size >= goal) break;
    if (row.hasPreview) add(row, true);
  }
  count('fill', fillStart);
  retrieval.summary.sources = counts;
  return rows.filter(row => picked.has(row.assetId));
}
