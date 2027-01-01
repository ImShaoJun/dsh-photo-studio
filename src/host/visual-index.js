import { createHash } from 'node:crypto';
import { addAbortListener } from 'node:events';

export const NOTE_BATCH = 48;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stale = () => { throw Object.assign(new Error('照片分析范围或模型已变化，请核对发送张数后重试。'), { code: 'STALE_ANALYSIS' }); };

// The only persistent model output is five short, observable fields in a fixed order.
// The description request has no access to filenames, user feedback or task prompts.
function valid(note) {
  return Array.isArray(note) && note.length === 5 && note.every(v =>
    typeof v === 'string' && v.length <= 40 && !/[\x00-\x1f]/.test(v)) && note.some(v => v.trim());
}

export function parseNotes(reply, count) {
  const result = Array(count);
  const invalid = () => { throw new Error('画面分析返回的编号或描述不完整。这一批没有保存，可重试或改用直接看图。'); };
  if (!Array.isArray(reply?.photos) || reply.photos.length !== count) invalid();
  for (const entry of reply.photos) {
    if (!Array.isArray(entry)) invalid();
    const [number, ...note] = entry;
    if (!Number.isInteger(number) || number < 1 || number > count || result[number - 1] || !valid(note)) invalid();
    result[number - 1] = note.map(field => field.trim());
  }
  return result;
}

function identity(album, row, model) {
  if (album.scanId === 'sample') return hash(['sample-atlas-1', model, row.assetId]);
  return hash(['notes-1', model, album.key, row.assetId, row.previewSource,
    row.files.map(file => [file.id, album.stats.get(file.id)])]);
}

export function createVisualIndex({ library, modelKey, describePhotos, safeDirectory, checkedStat }) {
  let epoch = new AbortController();
  const sample = new Map(), building = new Map();
  function clear() {
    epoch.abort();
    epoch = new AbortController();
    sample.clear();
    building.clear();
  }
  function enabled(album) {
    return !!(modelKey && describePhotos && (album.scanId === 'sample' || library?.settings().available));
  }
  function read(album, key) {
    const note = album.scanId === 'sample' ? sample.get(key) : library.readNote(key);
    return valid(note) ? note : undefined;
  }
  function status(album) {
    if (!enabled(album)) return;
    const model = modelKey();
    if (!model) return;
    const entries = [];
    for (const row of album.index) {
      if (!row.hasPreview) continue;
      const note = read(album, identity(album, row, model));
      if (note) entries.push([row.assetId, note]);
    }
    return { model, entries, batchSize: NOTE_BATCH, temporary: album.scanId === 'sample' };
  }
  async function check(album, rows, signal) {
    signal.throwIfAborted();
    if (album.scanId === 'sample') return;
    await safeDirectory(album.path, signal);
    for (const row of rows) {
      signal.throwIfAborted();
      for (const file of row.files) await checkedStat(album, album.byFile.get(file.id));
    }
    await safeDirectory(album.path, signal);
  }
  // Serialize only the creation of missing notes. Independent selection calls
  // can run concurrently. A waiting task rechecks the cache after each writer.
  async function acquire(id, signal) {
    while (building.has(id)) {
      signal.throwIfAborted();
      let listener;
      const cancelled = new Promise((_, reject) => { listener = addAbortListener(signal, () => reject(signal.reason)); });
      try { await Promise.race([building.get(id), cancelled]); }
      finally { listener[Symbol.dispose](); }
    }
    signal.throwIfAborted();
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    building.set(id, pending);
    return () => {
      if (building.get(id) === pending) building.delete(id);
      release();
    };
  }
  async function run(album, plan, options, decide) {
    // Old clients, index-only requests and explicit visual rechecks never read or write notes.
    if (!plan || options.withImages !== true) return decide(options);
    if (!enabled(album) || !plan.model || plan.model !== modelKey() || !Array.isArray(plan.uploadIds)) stale();
    const signal = AbortSignal.any([options.signal, epoch.signal]);
    const allowed = new Set(plan.uploadIds);
    const notes = new Map();
    const release = await acquire(album.scanId, signal);
    let missing;
    try {
      const rows = options.rows.filter(row => row.hasPreview);
      await check(album, rows, signal);
      missing = [];
      for (const row of rows) {
        const key = identity(album, row, plan.model);
        const note = read(album, key);
        if (note) notes.set(row.assetId, note);
        else {
          // Never silently re-upload a photo the UI said would be reused.
          if (!allowed.has(row.assetId)) stale();
          missing.push({ key, row });
        }
      }
      const batches = Math.ceil(missing.length / NOTE_BATCH);
      for (let offset = 0; offset < missing.length; offset += NOTE_BATCH) {
        signal.throwIfAborted();
        if (modelKey() !== plan.model) stale();
        const batch = missing.slice(offset, offset + NOTE_BATCH);
        options.onProgress?.({ stage: 'describe', batch: offset / NOTE_BATCH + 1, batches });
        const inputs = batch.map(item => item.row);
        const response = await describePhotos({ rows: inputs, demo: options.demo, signal, readPreview: options.readPreview });
        const values = parseNotes(response, inputs.length);
        await check(album, inputs, signal);
        signal.throwIfAborted();
        if (modelKey() !== plan.model) stale();
        for (const [i, { key, row }] of batch.entries()) {
          if (options.demo) sample.set(key, values[i]);
          else library.writeNote(key, values[i]);
          notes.set(row.assetId, values[i]);
        }
      }
    } finally { release(); }
    signal.throwIfAborted();
    if (modelKey() !== plan.model) stale();
    options.onProgress?.({ stage: 'choose', batch: 1, batches: 1 });
    const rows = options.rows.map(row => ({ ...row, visualNote: notes.get(row.assetId) }));
    const report = await decide({ ...options, signal, rows, withImages: false, readPreview: undefined, indexed: true });
    signal.throwIfAborted();
    return { ...report, inspected: missing.length, reused: notes.size - missing.length };
  }
  return { status, run, clear };
}
