import { setImmediate as yieldTurn, setTimeout as wait } from 'node:timers/promises';
import { clipVersion, modelSize, installed, installModel, removeModel } from './clip-model.js';
import { createClipRuntime } from './clip-runtime.js';

function identity(album, row) {
  return JSON.stringify([clipVersion, album.key, row.assetId, row.previewSource,
    row.files.map(file => [file.id, album.stats.get(file.id)])]);
}

export function cosine(vector, query) {
  let value = 0;
  for (let i = 0; i < query.length; i++) value += vector[i] * query[i];
  return value;
}

// This service never calls DSH's model or exposes embeddings, model paths or
// thumbnails through RPC. Only the owner can start a download or query a scan.
export function createSemanticIndex({ library, read, validate, runtime = createClipRuntime(library.modelDir),
  models = { installed, installModel, removeModel } }) {
  const dir = library.modelDir;
  let album, build, transfer, locked = false, closed = false, available = false, issue = '';
  let phase = 'idle', total = 0, failed = 0, skipped = 0;
  const vectors = new Map();
  const running = new Set();
  const ready = models.installed(dir).then(value => { available = value; });
  const enabled = () => {
    const settings = library.settings();
    return !closed && settings.semanticEnabled && settings.cache && settings.available;
  };
  async function status() {
    await ready;
    const settings = library.settings();
    return { enabled: settings.semanticEnabled, cache: settings.cache && settings.available,
      installed: available, modelSize, cached: library.vectorCount(), issue,
      transfer: transfer && { type: transfer.type, bytes: transfer.bytes },
      scanId: album?.scanId, phase, total, indexed: vectors.size, failed, skipped };
  }
  function cancel(next = 'idle') {
    build?.abort();
    build = null;
    vectors.clear();
    failed = 0;
    phase = next;
  }
  async function prepare(rows, signal) {
    const images = [];
    for (let i = 0; i < rows.length; i += 2) {
      signal.throwIfAborted();
      const pair = await Promise.all(rows.slice(i, i + 2).map(async item => {
        for (let retry = 0; ; retry++) {
          try {
            return { ...item, image: await read(item.row, signal) };
          } catch (error) {
            signal.throwIfAborted();
            if (error.code !== 'BUSY' || retry >= 10) return null;
            await wait(100, undefined, { signal });
          }
        }
      }));
      images.push(...pair);
    }
    return images;
  }
  async function index(scan, signal) {
    await ready;
    signal.throwIfAborted();
    if (!available || !enabled()) { phase = 'idle'; return; }
    phase = 'indexing';
    const pending = [];
    for (const [i, row] of scan.index.entries()) {
      if (i % 128 === 0) {
        await yieldTurn();
        signal.throwIfAborted();
      }
      if (!row.hasPreview) continue;
      const key = identity(scan, row);
      const cached = library.embedding(key);
      if (cached) vectors.set(row.assetId, cached);
      else pending.push({ row, key });
    }
    // Bound thumbnail pressure to one batch of eight ahead of inference.
    const prefetch = i => prepare(pending.slice(i, i + 8), signal).catch(error => ({ error }));
    let next = pending.length && prefetch(0);
    for (let i = 0; i < pending.length; i += 8) {
      const batch = await next;
      signal.throwIfAborted();
      if (batch.error) throw batch.error;
      if (i + 8 < pending.length) next = prefetch(i + 8);
      const items = batch.filter(Boolean);
      failed += batch.length - items.length;
      if (!items.length) continue;
      const output = await runtime.images(items.map(x => x.image), signal);
      signal.throwIfAborted();
      const saved = [];
      for (const [j, item] of items.entries()) {
        try { await validate(scan, item.row, signal); }
        catch { signal.throwIfAborted(); failed++; continue; }
        signal.throwIfAborted();
        saved.push([item, output[j]]);
      }
      signal.throwIfAborted();
      library.saveEmbeddings(saved.map(([item, vector]) => [item.key, vector]));
      for (const [item, vector] of saved) vectors.set(item.row.assetId, vector);
    }
    phase = 'done';
  }
  function start(scan) {
    cancel();
    album = scan;
    total = skipped = 0;
    if (!scan || closed) return;
    for (const row of scan.index) {
      if (row.hasPreview) total++;
      else if (row.pair !== 'related') skipped++;
    }
    if (!enabled() || transfer) return;
    if (issue === 'index') issue = '';
    build = new AbortController();
    const signal = AbortSignal.any([build.signal, scan.controller.signal]);
    const job = index(scan, signal).catch(() => {
      if (!signal.aborted) {
        phase = 'error';
        issue = 'index';
      }
    });
    running.add(job);
    void job.finally(() => running.delete(job));
  }
  // Host-only view over the authorized rows. Never return this through RPC.
  // Freeze coverage here, even if another batch completes during planning.
  async function snapshot(scan, rows, signal, waitForIndex = false) {
    if (scan !== album || !build || !enabled() || !available) return;
    signal = AbortSignal.any([signal, build.signal, scan.controller.signal]);
    while (waitForIndex && phase === 'indexing') await wait(100, undefined, { signal });
    signal.throwIfAborted();
    if (phase === 'error') return;
    const photos = new Map();
    for (const { assetId } of rows) {
      const vector = vectors.get(assetId);
      if (vector) photos.set(assetId, vector);
    }
    if (!photos.size) return;
    return { photos, signal, partial: phase !== 'done',
      async encode(phrase) {
        try { return await runtime.text(phrase, signal); }
        catch (error) {
          signal.throwIfAborted();
          issue = 'index';
          throw error;
        }
      } };
  }
  async function search(scan, { query, assetIds, referenceId }, signal) {
    if (scan !== album || !build || !enabled() || !available || !vectors.size) throw new Error('Local index is not ready.');
    if ((referenceId == null && (typeof query !== 'string' || !query.trim() || query.length > 200)) ||
        !Array.isArray(assetIds) || assetIds.length > scan.index.length || assetIds.some(id => !scan.byAsset.has(id))) {
      throw new Error('Invalid local search.');
    }
    signal = AbortSignal.any([signal, build.signal, scan.controller.signal]);
    let encoded;
    if (referenceId != null) {
      if (!assetIds.includes(referenceId) || !vectors.has(referenceId)) {
        throw Object.assign(new Error('Reference has no embedding.'), { code: 'NO_REFERENCE' });
      }
      await validate(scan, scan.byAsset.get(referenceId), signal);
      encoded = vectors.get(referenceId);
    } else {
      try { encoded = await runtime.text(query.trim(), signal); }
      catch (error) {
        signal.throwIfAborted();
        issue = 'index';
        throw error;
      }
    }
    signal.throwIfAborted();
    const partial = phase !== 'done';
    const hits = [];
    for (const id of new Set(assetIds)) {
      const vector = vectors.get(id);
      if (vector && id !== referenceId) hits.push({ id, score: cosine(vector, encoded) });
    }
    const top = hits.sort((a, b) => b.score - a.score).slice(0, 36);
    for (const { id } of top) await validate(scan, scan.byAsset.get(id), signal);
    signal.throwIfAborted();
    return { ids: top.map(x => x.id), compared: hits.length, partial };
  }
  function install(source) {
    cancel();
    issue = '';
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60_000)]);
    const job = transfer = { type: source ? 'import' : 'download', bytes: 0, controller };
    job.done = (async () => {
      try {
        await runtime.stop();
        await models.installModel(dir, source, signal, bytes => { job.bytes = bytes; });
        available = true;
      } catch {
        if (!controller.signal.aborted) issue = job.type;
      } finally {
        transfer = null;
        if (!closed && !controller.signal.aborted && !issue) start(album);
      }
    })();
  }
  async function action({ op, source }) {
    await ready;
    if (closed || locked) throw new Error('Local search is busy.');
    if (op === 'cancel') {
      transfer?.controller.abort();
      await transfer?.done;
      if (available && !build) start(album);
      return status();
    }
    if (transfer && op !== 'disable') throw new Error('Wait for installation to finish.');
    locked = true;
    try {
      issue = '';
      switch (op) {
        case 'download': case 'import':
          if (!enabled() || (op === 'import' && !source)) throw new Error('Enable local search first.');
          install(op === 'import' ? source : null);
          break;
        case 'enable':
          await library.update({ semanticEnabled: true });
          start(album);
          break;
        case 'disable':
          transfer?.controller.abort();
          cancel();
          await Promise.all([transfer?.done, runtime.stop(), library.update({ semanticEnabled: false })]);
          break;
        case 'pause':
          cancel('paused');
          await runtime.stop();
          break;
        case 'resume':
          start(album);
          break;
        case 'clear': case 'remove':
          cancel('paused');
          await runtime.stop();
          if (library.settings().available) await library.update({ clearEmbeddings: true });
          if (op === 'remove') {
            await models.removeModel(dir);
            available = false;
            phase = 'idle';
          }
          break;
        default: throw new Error('Unknown local search operation.');
      }
      return status();
    } finally { locked = false; }
  }
  async function clear() {
    transfer?.controller.abort();
    cancel('paused');
    await Promise.all([transfer?.done, runtime.stop(), ...running]);
  }
  return { status, action, search, snapshot, validate, start, clear, async close() { closed = true; await clear(); } };
}
