import * as fs from 'node:fs/promises';
import { addAbortListener } from 'node:events';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { groupPhotoFiles, MARKS } from '../shared/assets.js';
import { buildPhotoIndex, PHOTO_PAGE_SIZE, PHOTO_GROUPS, PHOTO_PAIRS, queryPhotoIndex } from '../shared/photo-index.js';
import { readJpegMetadata } from './exif.js';
import { hasCameraPreview, pairedRw2, photoSettings } from '../shared/adjustments.js';
import { readRw2Preview } from './rw2.js';
import { decodeRaw, RAW_FILE_LIMIT, rawDecoderInstalled } from './decode-raw.js';
import { createThumbnail } from './thumbnails.js';
import { createPreviewQueue } from '../shared/preview-queue.js';
import { createReviewActions } from './reviews.js';
import { sample } from '../shared/sample.js';
import { isPhoto } from '../shared/tasks.js';
import { createTaskActions, TASK_METHODS } from './tasks.js';
import { createReviewRunner } from './review-budget.js';
import { createVisualIndex } from './visual-index.js';
import { createSemanticIndex } from './semantic-index.js';
import { installedArt } from './art.js';
import { renderPhoto } from './retouch.js';
import { samplePreview } from './analysis.js';
import { extractFeatures } from './grouping.js';
import { similarPhotos } from './similar.js';

export const LIMITS = Object.freeze({ pageSize: PHOTO_PAGE_SIZE, previewBytes: 20 * 1024 * 1024 });
const HEADER_BYTES = 256 * 1024;
const HEADER_READERS = 4;
const THUMBNAIL_BUDGET = 16 * 1024 * 1024;
const supported = /\.(?:raw|cr2|cr3|nef|nrw|arw|srf|sr2|raf|orf|rw2|pef|srw|3fr|fff|iiq|rwl|dng|jpg|jpeg|xmp|arp|psd)$/i;
const hash = text => createHash('sha256').update(text).digest('hex');
function fail(code, message) { throw Object.assign(new Error(message), { code }); }
function stylePreference(args) {
  return typeof args.preference === 'string' ? args.preference.trim().slice(0, 600) : '';
}
function cancelled(signal) { signal?.throwIfAborted(); }
const fingerprint = s => `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;

// Never start one open/read chain per photo. Drain the open handles on cancellation.
async function indexHeaders(items, signal, inspect) {
  let next = 0;
  async function worker() {
    while (next < items.length) {
      cancelled(signal);
      await inspect(items[next++]);
    }
  }
  const results = await Promise.allSettled(Array.from({ length: Math.min(HEADER_READERS, items.length) }, worker));
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
}

// The JPEG frame usually follows EXIF. Extend the read only for a longer header.
async function readHeader(read, { offset, length }) {
  const prefix = await read(offset, Math.min(length, 16 * 1024));
  const meta = readJpegMetadata(prefix);
  const limit = Math.min(length, HEADER_BYTES);
  if (meta.status === 'unreadable' || (meta.width && meta.height) || prefix.length >= limit) return meta;
  const rest = await read(offset + prefix.length, limit - prefix.length);
  return readJpegMetadata(Buffer.concat([prefix, rest]));
}

// Galleries prefer an external JPEG. Only the editor may need a second,
// in-camera reference, and it must come from the selected RW2 itself.
async function embeddedPreview(file, read, signal) {
  const range = await readRw2Preview({ size: file.size, read, signal });
  if (!range || range.length > LIMITS.previewBytes) return null;
  const exif = await readHeader(read, range);
  if (!exif.width || !exif.height || exif.width * exif.height > 100_000_000) return null;
  return { range, exif };
}

// allowRoot is constructor-only for workspace fixtures; never accepted from wire or tool input.
export function createPhotoBackend({ store, reviewStore = store, taskStore = store, allowRoot, library, modelStatus, modelKey, describePhotos, focusPhotos, planSelection, io = fs, paths = path, analyzePhotos, selectPhotos, advisePhoto,
  detectArt = installedArt, art = detectArt(), rawDecoder = rawDecoderInstalled() ? decodeRaw : null } = {}) {
  let active = null, busy = false, chain = Promise.resolve();
  let rawJob = null, artSignal = null;
  const thumbnailQueue = createPreviewQueue(2);
  let thumbnailBytes = 0;
  const thumbnailCache = new Map(), thumbnailJobs = new Map();
  const lifetime = new AbortController();
  const analyses = new Set();
  const sampleReviews = new Map();
  const root = allowRoot && paths.resolve(allowRoot);
  const canonical = p => paths === path.win32 ? p.toLowerCase() : p;
  function validate(input) {
    if (typeof input !== 'string' || input.length > 1024 || /[\x00-\x1f]/.test(input) || input.startsWith('\\\\') || input.startsWith('//')) fail('INVALID_PATH', 'Choose an absolute local folder.');
    if (!paths.isAbsolute(input) || input.split(paths === path.win32 ? /[\\/]/ : '/').some(p => p === '..' || p === '.')) fail('INVALID_PATH', 'Absolute paths without traversal are required.');
    if (paths === path.win32 && (!/^[a-z]:[\\/]/i.test(input) || /[<>:"|?*]/.test(input.slice(2)) ||
        input.split(/[\\/]/).some(p => /[. ]$/.test(p) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)))) fail('INVALID_PATH', 'Alternate streams and ambiguous Windows names are forbidden.');
    const resolved = paths.resolve(input), relative = paths.relative(root || paths.parse(resolved).root, resolved);
    if (!relative || relative === '..' || relative.startsWith('..' + paths.sep) || paths.isAbsolute(relative)) fail('OUTSIDE_SCOPE', 'Choose a folder below the drive root.');
    return resolved;
  }
  async function safeDirectory(directory, signal) {
    cancelled(signal);
    // Check every ancestor as well as realpath, so junctions pointing inside are refused too.
    let cursor = paths.parse(directory).root;
    for (const part of directory.slice(cursor.length).split(paths.sep).filter(Boolean)) {
      cursor = paths.join(cursor, part); const info = await io.lstat(cursor); cancelled(signal);
      if (info.isSymbolicLink() || !info.isDirectory()) fail('UNSAFE_DIRECTORY', 'Symbolic links/junctions are not allowed.');
      if (canonical(await io.realpath(cursor)) !== canonical(cursor)) fail('UNSAFE_DIRECTORY', 'Directory resolves through a link or alias.');
    }
  }
  function scope(args) { if (!active || args.scanId !== active.scanId) fail('STALE_SCOPE', 'Select and scan the directory again.'); return active; }
  function requireOwner(caller) {
    if (caller !== 'user') fail('FORBIDDEN', 'Only the owner in the Photograph UI can confirm or change human decisions.');
  }
  function transact(work) {
    const operation = chain.then(work);
    chain = operation.catch(() => {});
    return operation;
  }
  const reviews = createReviewActions({ store: reviewStore, scope, transact, fail, safeDirectory, checkedStat });
  const visualIndex = createVisualIndex({ library, modelKey, describePhotos, safeDirectory, checkedStat });
  const semantic = library?.modelDir && createSemanticIndex({
    library,
    read(row, signal) {
      cancelled(signal);
      return thumbnail(active, active.tokens.get(active.snapshot.previews[row.assetId].token), signal);
    },
    async validate(scan, row, signal) {
      await safeDirectory(scan.path, signal);
      await checkedStat(scan, scan.tokens.get(scan.snapshot.previews[row.assetId].token).file);
    },
  });
  const runReview = createReviewRunner({ visualIndex, readFeatures, focusPhotos, modelKey, marksFor, semantic, planSelection });
  let rendering = false;
  async function cameraSource(album, row, signal) {
    if (hasCameraPreview(row)) return album.tokens.get(album.snapshot.previews[row.assetId]?.token);
    if (!pairedRw2(row)) return null;
    const file = album.byFile.get(row.files.find(f => f.kind === 'raw').id);
    if (!album.embedded.has(file.id)) {
      const result = await withCheckedFile(album, file, signal, read => embeddedPreview(file, read, signal));
      album.embedded.set(file.id, result ? { file, ...result.range, source: 'rw2-embedded' } : null);
    }
    return album.embedded.get(file.id);
  }
  // Only small rendered JPEGs live here. Discard on folder change and never
  // publish the edited pixels to the library or the cross-task visual index.
  const artCache = new Map();
  function rememberPreview(key, frame) {
    if (frame.bytes.length > 3 * 1024 * 1024) return;
    artCache.delete(key);
    if (artCache.size >= 4) artCache.delete(artCache.keys().next().value);
    artCache.set(key, frame);
  }
  async function artImage(album, row, settings, { exportCopy, cameraMatch, source }, signal) {
    if (!art) fail('ART_UNAVAILABLE', '未检测到 ART，请使用快速预览。');
    const demo = album.scanId === 'sample';
    const sources = demo ? [] : row.files.map(f => album.byFile.get(f.id));
    const raws = sources.filter(f => f.kind === 'raw');
    const file = raws[0] ?? sources.find(f => f.kind === 'jpeg');
    if (!demo && (!file || raws.length > 1)) fail('ART_SOURCE', '无法确定这张照片的原文件。');
    const raw = file?.kind === 'raw';
    const cacheKey = tone => JSON.stringify([album.scanId, row.assetId, !!cameraMatch, tone]);
    const key = cacheKey(settings);
    const cached = !exportCopy && artCache.get(key);
    if (cached) {
      artCache.delete(key);
      artCache.set(key, cached);
      return { ...cached, cached: true, elapsedMs: 0 };
    }
    // An aborted CLI may still be closing its files. Never overlap workers.
    if (rawJob && artSignal?.aborted) await rawJob.catch(() => {});
    cancelled(signal);
    if (rawJob) fail('RAW_BUSY', '正在处理另一张照片，请稍后重试。');
    const run = async () => {
      const options = { exe: art.exe, settings, exportCopy, raw, signal, cameraMatch };
      if (demo) {
        const bytes = await samplePreview(row);
        return art.render({ ...options, size: bytes.length, extension: 'jpg',
          read: (offset, length) => bytes.subarray(offset, offset + length) });
      }
      return withCheckedFile(album, file, signal, read => {
        if (cameraMatch) {
          if (source?.source !== 'rw2-embedded' || source.file.id !== file.id) fail('UNKNOWN_PREVIEW', '未找到对应的机内预览。');
          options.curves = album.cameraLooks.get(file.id);
          options.readReference = () => read(source.offset, source.length);
        }
        return art.render({ ...options, read, size: file.size, extension: file.extension });
      });
    };
    try {
      artSignal = signal;
      rawJob = run();
      const { curves, neutralPreview, ...result } = await rawJob;
      cancelled(signal);
      if (!demo) scope(album);
      // Three 256-byte tables per RW2, specific to this authorized scan.
      if (cameraMatch && curves) album.cameraLooks.set(file.id, curves);
      const frame = { ...result, source: raw ? 'raw' : 'jpeg' };
      if (!exportCopy) {
        if (cameraMatch && neutralPreview) rememberPreview(cacheKey(photoSettings()), { ...neutralPreview, source: 'raw' });
        rememberPreview(key, frame);
      }
      return frame;
    } finally { rawJob = null; artSignal = null; }
  }
  async function editImage(album, row, settings, signal, artOptions, previewEdge) {
    if (artOptions?.reference) {
      return renderPhoto(await readJpeg(album, artOptions.reference, signal), null, signal);
    }
    if (artOptions) {
      const { bytes, ...info } = await artImage(album, row, settings, artOptions, signal);
      const output = artOptions.thumbnail ? await createThumbnail(bytes, signal) : bytes;
      return { ...info, engine: artOptions.cameraMatch ? 'art-camera' : 'art', mime: 'image/jpeg', size: artOptions.thumbnail ? 'thumbnail' : 'preview',
        dataUrl: 'data:image/jpeg;base64,' + output.toString('base64') };
    }
    if (rendering) fail('BUSY', '正在处理另一张照片，请稍后重试。');
    rendering = true;
    try {
      const source = album.tokens?.get(album.snapshot?.previews[row.assetId]?.token);
      if (album.scanId !== 'sample' && !source) fail('UNKNOWN_PREVIEW', '没有可用的 JPEG 预览。');
      const bytes = album.scanId === 'sample' ? await samplePreview(row) : await readJpeg(album, source, signal);
      return await renderPhoto(bytes, settings, signal, previewEdge);
    } finally { rendering = false; }
  }
  // All consumers share this binding. A newly installed engine becomes usable
  // immediately, without replacing one in use or taking a path from an RPC.
  function artStatus(refresh = false) {
    if (refresh && !art) art = detectArt();
    return { artTarget: process.platform + '-' + process.arch, artVersion: art?.version ?? null };
  }
  const tasks = createTaskActions({ store: taskStore, runReview, scope, transact, fail, safeDirectory, checkedStat,
    preview, selectPhotos, advisePhoto, editImage, cameraSource, modelKey, artStatus });
  async function marksFor(s) { const all = await store.loadAll(); const value = all.tables?.marks?.[s.key]; return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {}; }
  // Pair the complete directory before splitting it into pages. A file at a
  // page boundary can belong to a JPEG, RAW or sidecar anywhere in the list.
  let staged, expire;
  function discardStaged() {
    clearTimeout(expire);
    staged?.controller.abort();
    staged = null;
  }
  async function inventory(directory, signal) {
    await safeDirectory(directory, signal);
    const files = [], stats = new Map(), pending = [];
    let enumerated = 0;
    async function flush() {
      await indexHeaders(pending, signal, async name => {
        const filePath = paths.join(directory, name);
        const stat = await io.lstat(filePath);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1 ||
            canonical(await io.realpath(filePath)) !== canonical(filePath)) return;
        const id = hash(canonical(filePath));
        files.push({ id, path: filePath, name, source: 'real', size: stat.size, modifiedAt: stat.mtimeMs });
        stats.set(id, fingerprint(stat));
      });
      pending.length = 0;
    }
    const dir = await io.opendir(directory);
    try {
      for await (const { name } of dir) {
        cancelled(signal);
        enumerated++;
        if (!supported.test(name) || name.startsWith('._') || /[\x00-\x1f]/.test(name)) continue;
        pending.push(name);
        if (pending.length === PHOTO_PAGE_SIZE) await flush();
      }
      await flush();
    } finally {
      await dir.close().catch(e => { if (e.code !== 'ERR_DIR_CLOSED') throw e; });
    }
    await safeDirectory(directory, signal);
    cancelled(signal);
    files.sort((a, b) => a.name.localeCompare(b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const catalog = groupPhotoFiles(files, { source: 'real', posix: paths === path.posix });
    const totalPhotos = catalog.assets.filter(asset => asset.kind === 'photo').length;
    return { path: directory, scanId: randomUUID(), key: hash(canonical(directory)), catalog, stats, enumerated,
      byFile: new Map(catalog.files.map(file => [file.id, file])), byAsset: new Map(), index: [], previews: {},
      relations: new Map(catalog.relations.map(rel => [rel.fileId, rel])),
      originals: new Map(), tokens: new Map(), reused: 0, totalPhotos, loadedPhotos: 0,
      controller: new AbortController(), progress: new Map(), cameraLooks: new Map(), embedded: new Map() };
  }
  async function indexPage(next, signal) {
    const { catalog, stats, tokens, originals, previews, byFile } = next;
    const assets = catalog.assets.slice(next.index.length, next.index.length + PHOTO_PAGE_SIZE);
    const files = assets.flatMap(asset => asset.fileIds.map(id => byFile.get(id)));
    const metadata = new Map();
    async function header(file, inspect) {
      const key = 'header:' + file.id + ':' + stats.get(file.id);
      const cached = library?.get(key);
      if (cached) {
        try {
          const result = JSON.parse(cached.toString());
          if (file.kind === 'jpeg' || (result?.range && result.exif && result.range.length <= LIMITS.previewBytes)) {
            next.reused++;
            return result;
          }
        } catch { /* A corrupt cache entry is a miss. */ }
      }
      const result = await withCheckedFile(next, file, signal, inspect);
      if (result) library?.put(key, Buffer.from(JSON.stringify(result)));
      return result;
    }
    await indexHeaders(files.filter(file => file.kind === 'jpeg'), signal, async file => {
      try {
        metadata.set(file.id, await header(file,
          read => readHeader(read, { offset: 0, length: file.size })));
      } catch {
        cancelled(signal);
        metadata.set(file.id, { status: 'unreadable' });
      }
    });
    await indexHeaders(assets, signal, async asset => {
      const members = asset.fileIds.map(id => byFile.get(id));
      const jpeg = members.find(file => file.kind === 'jpeg' && file.size <= LIMITS.previewBytes);
      const raws = members.filter(file => file.kind === 'raw');
      if (rawDecoder && raws.length === 1 && raws[0].size > 0 && raws[0].size <= RAW_FILE_LIMIT) originals.set(asset.id, raws[0]);
      const rw2 = raws.length === 1 && raws[0].extension === 'rw2' && raws[0];
      let preview = jpeg && { file: jpeg, offset: 0, length: jpeg.size, source: 'jpeg' };
      if (rw2 && (!jpeg || metadata.get(jpeg.id)?.status === 'unreadable')) {
        try {
          const result = await header(rw2, read => embeddedPreview(rw2, read, signal));
          if (result) {
            preview = { file: rw2, ...result.range, source: 'rw2-embedded' };
            metadata.set(rw2.id, result.exif);
          }
        } catch { cancelled(signal); }
      }
      if (!preview) return;
      const token = randomUUID();
      // Only the host knows file offsets. Neither UI nor agent can specify a byte range.
      tokens.set(token, preview);
      previews[asset.id] = { fileId: preview.file.id, token, source: preview.source };
    });
    const rows = buildPhotoIndex({ assets, files }, metadata, previews)
      .map(row => ({ ...row, canDecodeRaw: originals.has(row.assetId) }));
    next.index.push(...rows);
    for (const row of rows) next.byAsset.set(row.assetId, row);
    next.loadedPhotos += rows.filter(isPhoto).length;
    return rows;
  }
  async function finishScan(next, signal) {
    const { path: directory, scanId, catalog, previews, index, enumerated, reused } = next;
    const [marks, reviewRows] = await Promise.all([marksFor(next), reviews.list(next)]);
    await safeDirectory(directory, signal);
    cancelled(signal);
    next.snapshot = {
      path: directory, scanId, catalog, marks, previews, index, reviews: reviewRows,
      limits: LIMITS, reused, skipped: enumerated - catalog.files.length, enumerated,
      supportedCount: catalog.files.length, truncated: false,
    };
    if (library) {
      try {
        await library.update({ folder: { path: directory, name: paths.basename(directory), count: next.totalPhotos } });
      } catch { next.snapshot.historyUnavailable = true; }
      cancelled(signal);
    }
    active?.controller.abort();
    artCache.clear();
    active = next;
    staged = null;
    semantic?.start(active);
  }
  async function scan(args, caller, signal) {
    const resume = args.method === 'scanNext';
    if (resume) {
      requireOwner(caller);
      if (!staged || args.scanId !== staged.scanId || args.offset !== staged.index.length) {
        fail('STALE_SCOPE', '目录加载已失效，请重新打开。');
      }
    } else {
      const directory = validate(args.path);
      if (!(caller === 'user' && args.confirmed === true) && (!active || canonical(directory) !== canonical(active.path))) fail('USER_CONSENT_REQUIRED', 'Only the owner UI can select or authorize a new directory.');
      // Agent reads the approved snapshot; it cannot invalidate the owner's live preview/mark session.
      if (caller !== 'user') return { ...active.snapshot, marks: await marksFor(active) };
    }
    if (busy) fail('BUSY', 'A scan is already in progress.');
    busy = true;
    clearTimeout(expire);
    try {
      const paged = resume || (args.view === 'workbench' && args.batched === true);
      if (!resume) {
        discardStaged();
        staged = await inventory(validate(args.path), signal);
        if (args.requirePhotos === true && !staged.totalPhotos) {
          fail('EMPTY_DIRECTORY', 'No supported photos found in the scanned files. Choose the folder containing the photos.');
        }
      }
      const next = staged;
      signal = AbortSignal.any([signal, next.controller.signal]);
      if (resume) await safeDirectory(next.path, signal);
      let rows;
      do {
        rows = await indexPage(next, signal);
        cancelled(signal);
      } while (!paged && next.index.length < next.catalog.assets.length);
      // Never publish partial task signatures, pair counts or agent access.
      const more = next.index.length < next.catalog.assets.length;
      if (!more) await finishScan(next, signal);
      else {
        expire = setTimeout(discardStaged, 120000);
        expire.unref?.();
      }
      if (paged) {
        const relations = rows.flatMap(row => row.files.map(file => next.relations.get(file.id)).filter(Boolean));
        const { catalog, previews, ...last } = next.snapshot ?? {};
        return { ...last, scanId: next.scanId, index: rows, relations, loadedPhotos: next.loadedPhotos,
          totalPhotos: next.totalPhotos, nextOffset: more ? next.index.length : null };
      }
      if (args.view === 'workbench') {
        const { catalog, previews, ...view } = next.snapshot;
        return { ...view, relations: catalog.relations };
      }
      return next.snapshot;
    } catch (error) {
      discardStaged();
      throw error;
    } finally { busy = false; }
  }
  async function checkedStat(s, file) {
    const before = await io.lstat(file.path);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink > 1 || fingerprint(before) !== s.stats.get(file.id) || canonical(await io.realpath(file.path)) !== canonical(file.path)) fail('FILE_CHANGED', 'File changed; scan again.');
    return before;
  }
  async function withCheckedFile(s, file, signal, work) {
    await safeDirectory(s.path, signal);
    const before = await checkedStat(s, file);
    const handle = await io.open(file.path, 'r');
    try {
      const stat = await handle.stat();
      if (fingerprint(stat) !== fingerprint(before) || !stat.isFile() || stat.nlink > 1) fail('FILE_CHANGED', 'File changed; scan again.');
      const result = await work(async (offset, length) => {
        cancelled(signal);
        if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 ||
            length > LIMITS.previewBytes || offset > stat.size - length) fail('INVALID_RANGE', 'Invalid photo byte range.');
        const bytes = Buffer.alloc(length);
        let count = 0;
        while (count < length) {
          cancelled(signal);
          const chunk = await handle.read(bytes, count, Math.min(1024 * 1024, length - count), offset + count);
          if (!chunk.bytesRead) fail('FILE_CHANGED', 'File changed while reading.');
          count += chunk.bytesRead;
        }
        return bytes;
      });
      await safeDirectory(s.path, signal);
      const after = await checkedStat(s, file);
      if (fingerprint(await handle.stat()) !== fingerprint(after)) fail('FILE_CHANGED', 'File changed while reading.');
      cancelled(signal);
      return result;
    } finally { await handle.close(); }
  }
  async function readJpeg(s, { file, offset, length }, signal) {
    const bytes = await withCheckedFile(s, file, signal, read => read(offset, length));
    if (bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255) fail('INVALID_JPEG', 'File is not a supported JPEG preview.');
    return bytes;
  }
  function rememberThumbnail(key, bytes) {
    if (bytes.length > THUMBNAIL_BUDGET) return;
    while (thumbnailBytes + bytes.length > THUMBNAIL_BUDGET || thumbnailCache.size >= 128) {
      const oldest = thumbnailCache.keys().next().value;
      thumbnailBytes -= thumbnailCache.get(oldest).length;
      thumbnailCache.delete(oldest);
    }
    thumbnailCache.set(key, bytes);
    thumbnailBytes += bytes.length;
  }
  async function thumbnail(s, preview, signal) {
    const { file } = preview;
    const key = `${file.id}:${s.stats.get(file.id)}`;
    await safeDirectory(s.path, signal);
    await checkedStat(s, file);
    cancelled(signal);
    const cached = thumbnailCache.get(key);
    if (cached) {
      thumbnailCache.delete(key);
      thumbnailCache.set(key, cached);
      return cached;
    }
    const jobKey = `${s.scanId}:${key}`;
    if (thumbnailJobs.has(jobKey)) return thumbnailJobs.get(jobKey);
    if (thumbnailJobs.size >= 12) fail('BUSY', 'Thumbnail queue is full. Try again.');
    const task = thumbnailQueue.run(jobKey, async () => {
      // The UI and the Agent can await the same image. Its lifetime belongs to the scan.
      const jobSignal = s.controller.signal;
      const disk = library?.get('thumb:' + key);
      if (disk && disk.length > 3 && disk.readUIntBE(0, 3) === 0xffd8ff) {
        rememberThumbnail(key, disk);
        return disk;
      }
      const bytes = await readJpeg(s, preview, jobSignal);
      const image = await createThumbnail(bytes, jobSignal);
      cancelled(jobSignal);
      library?.put('thumb:' + key, image);
      rememberThumbnail(key, image);
      return image;
    }).finally(() => thumbnailJobs.delete(jobKey));
    thumbnailJobs.set(jobKey, task);
    return task;
  }
  async function readFeatures(album, rows, signal) {
    const read = async row => {
      const source = album.tokens.get(album.snapshot.previews[row.assetId]?.token);
      if (!source) return null;
      await safeDirectory(album.path, signal);
      await checkedStat(album, source.file);
      const key = 'feature:' + source.file.id + ':' + album.stats.get(source.file.id);
      const cached = library?.get(key);
      if (cached) {
        try {
          const feature = JSON.parse(cached.toString());
          if (Array.isArray(feature?.values) && Number.isFinite(feature.score)) return feature;
        } catch { /* Recalculate this feature. */ }
      }
      const feature = await extractFeatures(await thumbnail(album, source, signal));
      if (feature) library?.put(key, Buffer.from(JSON.stringify(feature)));
      return feature;
    };
    const features = [];
    for (let i = 0; i < rows.length; i += 2) {
      cancelled(signal);
      features.push(...await Promise.all(rows.slice(i, i + 2).map(async row => {
        try { return album.scanId === 'sample' ? await extractFeatures(await samplePreview(row)) : await read(row); }
        catch (error) {
          cancelled(signal);
          if (error.code && !['INVALID_JPEG', 'UNKNOWN_PREVIEW'].includes(error.code)) throw error;
          return null;
        }
      })));
    }
    cancelled(signal);
    return features;
  }
  async function preview(args, caller, signal) {
    // The owner may inspect completed rows before the scan is published.
    // The agent and all task operations stay on the last complete snapshot.
    const s = caller === 'user' && staged && args.scanId === staged.scanId ? staged : scope(args);
    if (s === staged && !s.byAsset.has(args.assetId)) fail('UNKNOWN_PREVIEW', 'Photo has not loaded yet.');
    const token = args.assetId ? s.previews[args.assetId]?.token : args.token;
    const source = s.tokens.get(token);
    if (!source) fail('UNKNOWN_PREVIEW', 'No JPEG preview is available for this asset.');
    const small = caller !== 'user' || args.size === 'thumbnail';
    const bytes = small ? await thumbnail(s, source, signal)
      : await readJpeg(s, source, signal);
    cancelled(signal);
    if (s !== staged) scope(args);
    return { mime: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,' + bytes.toString('base64'), size: small ? 'thumbnail' : 'full', source: source.source };
  }
  async function develop(args, caller, signal) {
    requireOwner(caller);
    const s = scope(args);
    const file = s.originals.get(args.assetId);
    if (!file || !rawDecoder) fail('RAW_UNAVAILABLE', '这张照片没有可解码的 RAW 原片。');
    // Never queue or supersede a render. Keep the slot until the child has exited.
    if (rawJob) fail('RAW_BUSY', '当前正在处理一张 RAW，请稍后再试。');
    const controller = new AbortController();
    const sources = [signal, s.controller.signal, lifetime.signal].filter(Boolean);
    const subscriptions = sources.map(source => addAbortListener(source, () => controller.abort(source.reason)));
    try {
      const jobSignal = controller.signal;
      rawJob = withCheckedFile(s, file, jobSignal,
        read => rawDecoder({ read, size: file.size, signal: jobSignal, outputLimit: LIMITS.previewBytes }));
      const { bytes, width, height } = await rawJob;
      cancelled(jobSignal);
      scope(args);
      return { size: 'decoded', source: 'raw', width, height, mime: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,' + bytes.toString('base64') };
    } finally {
      for (const sub of subscriptions) sub[Symbol.dispose]();
      rawJob = null;
    }
  }
  function validatedFilters(args) {
    const filters = args.filters ?? {};
    if (!filters || typeof filters !== 'object' || Array.isArray(filters) ||
        Object.keys(filters).some(key => !['text', 'camera', 'pair', 'dateFrom', 'dateTo', 'mark', 'groupBy'].includes(key)) ||
        Object.values(filters).some(value => typeof value !== 'string' || value.length > 160) ||
        (filters.groupBy && !PHOTO_GROUPS.includes(filters.groupBy)) ||
        (filters.pair && !PHOTO_PAIRS.includes(filters.pair)) || (filters.mark && !MARKS.includes(filters.mark)) ||
        [filters.dateFrom, filters.dateTo].some(date => date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) ||
        (filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo)) fail('INVALID_FILTERS', 'Use valid query filters and ISO calendar dates.');
    return filters;
  }
  async function query(args, summary, signal) {
    const s = scope(args);
    const filters = validatedFilters(args);
    const marks = await marksFor(s);
    cancelled(signal);
    scope(args);
    const { rows, groups, ...counts } = queryPhotoIndex(filters.pair === 'related' ? s.index : s.index.filter(isPhoto), marks, filters);
    const offset = args.offset ?? 0, limit = args.limit ?? 20;
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 40) {
      fail('INVALID_PAGE', 'Offset must be nonnegative and limit must be between 1 and 40.');
    }
    const result = {
      scanId: s.scanId, ...counts, sampled: s.snapshot.truncated,
      groups: groups.map(({ assetIds, ...group }) => group),
    };
    if (summary) return result;
    return {
      ...result, offset, nextOffset: rows.length > offset + limit ? offset + limit : null,
      items: rows.slice(offset, offset + limit).map(row => ({ ...row, mark: marks[row.assetId] ?? 'unmarked' })),
    };
  }
  async function analyze(args, caller, signal) {
    requireOwner(caller);
    const demo = args.scanId === 'sample';
    const s = demo ? sample : scope(args);
    if (args.asTask !== undefined && typeof args.asTask !== 'boolean') fail('INVALID_REQUEST', '请明确是否将选片建议存为任务。');
    if (typeof args.request !== 'string' || !args.request.trim() || args.request.length > 4000) fail('INVALID_REQUEST', '请输入 1–4000 字的分析要求。');
    const filters = validatedFilters(args);
    const ids = args.assetIds ?? [];
    if (!Array.isArray(ids) || ids.length > s.index.length || ids.some(id => typeof id !== 'string')) fail('INVALID_REQUEST', '无效的照片选择。');
    const selected = new Set(ids);
    if (selected.size !== ids.length) fail('INVALID_REQUEST', '无效的照片选择。');
    if (analyses.has(s.scanId)) fail('BUSY', '此图库已有分析正在进行。');
    analyses.add(s.scanId);
    try {
      signal = demo ? signal : AbortSignal.any([signal, s.controller.signal]);
      const marks = demo ? args.sampleMarks ?? {} : await marksFor(s);
      const filtered = queryPhotoIndex(s.index, marks, filters);
      const rows = filtered.rows.filter(row => !selected.size || selected.has(row.assetId))
        .map(row => ({ ...row, mark: marks[row.assetId] ?? 'unmarked' }));
      if (!rows.length || (ids.length && rows.length !== ids.length)) fail('INVALID_REQUEST', '当前筛选下没有可分析的所选照片。');
      const { withImages } = args;
      if (withImages !== undefined && typeof withImages !== 'boolean') fail('INVALID_REQUEST', '请明确是否发送缩略图。');
      if (withImages && !rows.some(row => row.hasPreview)) fail('INVALID_REQUEST', '所选照片没有可分析的 JPEG 缩略图。');
      signal.throwIfAborted();
      const previews = withImages === false || demo ? null : new Set(rows.filter(row => row.hasPreview).map(row => row.assetId));
      const report = await runReview(s, args.visualPlan, {
        localSearch: args.asTask && args.localSearch?.enabled === true ? args.localSearch : undefined,
        reviewMode: args.reviewMode, preference: stylePreference(args), request: args.request.trim(),
        rows, demo, sampled: !demo && s.snapshot.truncated, withImages, signal,
        onProgress: progress => s.progress?.set('library', progress),
        readPreview: previews ? async assetId => {
          if (!previews.has(assetId)) fail('INVALID_REQUEST', '照片不在当前分析范围内。');
          return preview({ scanId: s.scanId, assetId, size: 'thumbnail' }, 'agent', signal);
        } : undefined }, analyzePhotos);
      signal.throwIfAborted();
      const answer = { coverage: report.review, ...(report.reused != null && { reused: report.reused }), summary: report.summary, model: report.model, count: rows.length, inspected: report.inspected };
      if (!report.items.length) return answer;
      if (args.asTask) {
        const created = await tasks.fromAnalysis(s, rows, { ...report, rawOnly: args.rawOnly === true,
          usedPreference: !!stylePreference(args) }, args.request.trim(), withImages, signal);
        if (created) return { ...answer, ...created };
      }
      if (demo) {
        const review = { id: randomUUID(), source: 'agent', status: 'pending', items: report.items };
        sampleReviews.set(review.id, review);
        if (sampleReviews.size > 100) sampleReviews.delete(sampleReviews.keys().next().value);
        return { ...answer, review };
      }
      return { ...answer, ...await reviews.propose({ scanId: s.scanId, items: report.items }, 'agent', signal) };
    } finally {
      s.progress?.delete('library');
      analyses.delete(s.scanId);
    }
  }
  async function taskFromReview(args, caller, signal) {
    requireOwner(caller);
    const demo = args.scanId === 'sample';
    const s = demo ? sample : scope(args);
    if (!demo) signal = AbortSignal.any([signal, s.controller.signal]);
    const review = demo ? sampleReviews.get(args.reviewId)
      : (await reviews.list(s)).find(record => record.id === args.reviewId);
    cancelled(signal);
    return tasks.fromReview(s, review, signal);
  }
  async function setMarks(args, signal) {
    const s = scope(args); if (!Array.isArray(args.updates) || args.updates.length > s.byAsset.size) fail('INVALID_MARKS', 'Invalid mark update count.');
    const ids = new Set(s.catalog.assets.map(a => a.id));
    for (const update of args.updates) if (!update || !ids.has(update.assetId) || !['unmarked', 'keep', 'candidate', 'reject'].includes(update.mark)) fail('INVALID_MARKS', 'Invalid asset or mark.');
    return transact(async () => { cancelled(signal); const marks = await marksFor(s); cancelled(signal); scope(args); for (const u of args.updates) { if (u.mark === 'unmarked') delete marks[u.assetId]; else marks[u.assetId] = u.mark; } await store.putRecord('marks', s.key, marks); return { marks }; });
  }
  return { async dispatch(args, { caller = 'agent', signal } = {}) {
    // RAW rendering detaches its own cancellation listeners after each photo.
    if (args?.method === 'decodeRaw') {
      cancelled(signal);
      cancelled(lifetime.signal);
      return develop(args, caller, signal);
    }
    signal = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
    cancelled(signal); if (!args || typeof args !== 'object') fail('INVALID_REQUEST', 'Object request required.');
    if (TASK_METHODS.has(args.method)) {
      requireOwner(caller);
      return tasks.dispatch(args, signal);
    }
    switch (args.method) {
      case 'semanticStatus':
      case 'semanticAction':
      case 'semanticSearch': {
        requireOwner(caller);
        if (!semantic) fail('UNAVAILABLE', 'Local search unavailable.');
        if (args.method === 'semanticStatus') return semantic.status();
        if (args.method === 'semanticSearch') return semantic.search(scope(args), args, signal);
        if (args.scanId) scope(args);
        let source;
        if (args.op === 'import') {
          source = validate(args.source);
          await safeDirectory(source, signal);
        }
        cancelled(signal);
        return semantic.action({ op: args.op, source });
      }
      case 'librarySettings':
        requireOwner(caller);
        if (!library) fail('UNAVAILABLE', '本地设置不可用。');
        if (!args.update) {
          const settings = library.settings();
          if (args.overview !== true) return settings;
          const keys = settings.recent.map(folder => hash(canonical(folder.path)));
          return { ...settings, projects: await tasks.recentProjects(keys, signal) };
        }
        if (args.update.clear || args.update.clearNotes || args.update.cache === false) visualIndex.clear();
        if (args.update.clear || args.update.cache === false) {
          await semantic?.clear();
          artCache.clear();
          active?.cameraLooks.clear();
          thumbnailCache.clear();
          thumbnailBytes = 0;
        }
        const updated = await library.update({ clearNotes: args.update.clearNotes === true, preference: args.update.preference,
          editPreferences: args.update.editPreferences, cache: args.update.cache,
          forget: args.update.forget === true, clear: args.update.clear === true });
        if (args.update.cache === true && !args.update.clear) semantic?.start(active);
        return updated;
      case 'modelStatus': {
        requireOwner(caller);
        const status = await modelStatus?.() ?? { mode: 'unknown' };
        if (!args.scanId || !describePhotos) return status;
        const album = args.scanId === 'sample' ? sample : scope(args);
        return { ...status, visualIndex: visualIndex.status(album) };
      }
      case 'scan':
      case 'scanNext': return scan(args, caller, signal);
      case 'cancelScan':
        requireOwner(caller);
        if (staged && args.scanId === staged.scanId) discardStaged();
        return {};
      case 'preview': return preview(args, caller, signal);
      case 'analyze': return analyze(args, caller, signal);
      case 'taskFromReview': return taskFromReview(args, caller, signal);
      case 'groupFeatures': {
        requireOwner(caller);
        const album = args.scanId === 'sample' ? sample : scope(args);
        const ids = args.assetIds;
        if (!Array.isArray(ids) || ids.length > 24 || !ids.length || new Set(ids).size !== ids.length)
          fail('INVALID_REQUEST', '每次最多比较 24 张照片。');
        const rows = ids.map(id => album.byAsset?.get(id) ?? album.index.find(row => row.assetId === id));
        if (rows.some(row => !row?.hasPreview)) fail('INVALID_REQUEST', '照片不在当前可预览范围。');
        if (album !== sample) signal = AbortSignal.any([signal, album.controller.signal]);
        return { features: await readFeatures(album, rows, signal) };
      }
      case 'similarPhotos':
        requireOwner(caller);
        return similarPhotos(args.scanId === 'sample' ? sample : scope(args), args, preview, signal, semantic);
      case 'aiProgress':
        requireOwner(caller);
        return { progress: scope(args).progress.get(args.taskId ?? 'library') ?? null };
      case 'query': return query(args, false, signal);
      case 'summarize': return query(args, true, signal);
      case 'getReviews': return { reviews: await reviews.list(scope(args)) };
      case 'propose': return reviews.propose(args, caller, signal);
      case 'resolveReview': requireOwner(caller); return reviews.resolve(args, signal);
      case 'getMarks': return { marks: await marksFor(scope(args)) };
      case 'setMarks': requireOwner(caller); return setMarks(args, signal);
      case 'status': return { approved: !!active, path: active?.path ?? null, scanId: active?.scanId ?? null, busy, limits: LIMITS, readOnly: true, persistence: 'host-storage' };
      default: fail('UNKNOWN_METHOD', 'Unknown Photograph operation.');
    }
  }, async close() {
    lifetime.abort();
    discardStaged();
    visualIndex.clear();
    active?.controller.abort();
    await semantic?.close();
    thumbnailQueue.close();
    await Promise.allSettled([chain, rawJob, ...thumbnailJobs.values()]);
    active = null;
    artCache.clear();
    await library?.close();
    thumbnailCache.clear();
  } };
}
