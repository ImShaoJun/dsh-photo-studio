import { descriptor } from './grouping.js';
import { isPhoto } from '../shared/tasks.js';
import { samplePreview } from './analysis.js';
import { alternatives } from './semantic-selection.js';

const NEIGHBORS = 24, RESULTS = 6;
const JPEG_PREFIX = 'data:image/jpeg;base64,';

function invalid(message) {
  throw Object.assign(new Error(message), { code: 'INVALID_REQUEST' });
}

function neighbors(rows, target, excluded) {
  const time = Date.parse(target.capturedAt);
  const position = rows.indexOf(target);
  return rows.map((row, i) => {
    const gap = Math.abs(Date.parse(row.capturedAt) - time);
    return { row, sameCamera: !!target.camera && target.camera === row.camera,
      gap: Number.isFinite(gap) ? gap : Infinity, offset: Math.abs(i - position) };
  }).filter(({ row }) => row.hasPreview && row !== target && !excluded.has(row.assetId))
    .sort((a, b) => Number.isFinite(b.gap) - Number.isFinite(a.gap) ||
      b.sameCamera - a.sameCamera || a.gap - b.gap || a.offset - b.offset)
    .slice(0, NEIGHBORS);
}

export async function similarPhotos(album, args, preview, signal, semantic) {
  const { assetId, assetIds, excludeIds = [] } = args;
  const demo = album.scanId === 'sample';
  if (!demo) signal = AbortSignal.any([signal, album.controller.signal]);
  signal.throwIfAborted();
  const byId = album.byAsset ?? new Map(album.index.map(row => [row.assetId, row]));
  if (args.scanId !== album.scanId || !Array.isArray(assetIds) || assetIds.length > byId.size ||
      !Array.isArray(excludeIds) || excludeIds.length > assetIds.length) invalid('请使用当前任务的照片范围。');
  const scope = new Set(assetIds);
  const rows = assetIds.map(id => byId.get(id));
  if (!scope.has(assetId) || scope.size !== rows.length || rows.some(row => !row || !isPhoto(row)) ||
      excludeIds.some(id => !scope.has(id))) invalid('照片重复或不在当前选片范围内。');
  const target = byId.get(assetId);
  if (!demo && semantic && ['similar', 'burst', 'different'].includes(args.strategy)) {
    const snapshot = await semantic.snapshot(album, rows, signal);
    if (snapshot?.photos.has(assetId) || args.strategy === 'burst') {
      const photos = snapshot?.photos ?? new Map();
      const exclusions = new Set([...excludeIds, assetId]);
      const matches = alternatives(rows, assetId, exclusions, { photos, strategy: args.strategy }, RESULTS);
      for (const row of [target, ...matches]) await semantic.validate(album, row, signal);
      snapshot?.signal.throwIfAborted();
      return { assetIds: matches.map(row => row.assetId), compared: photos.size,
        strategy: args.strategy, partial: snapshot?.partial ?? false };
    }
    if (args.strategy === 'different') return { assetIds: [], compared: 0, strategy: 'different' };
  }
  const candidates = neighbors(rows, target, new Set(excludeIds));

  async function read(row) {
    signal.throwIfAborted();
    let bytes;
    if (demo) bytes = await samplePreview(row);
    else {
      const image = await preview({ scanId: album.scanId, assetId: row.assetId, size: 'thumbnail' }, 'user', signal);
      if (image.size !== 'thumbnail' || image.mime !== 'image/jpeg' || !image.dataUrl?.startsWith(JPEG_PREFIX)) return null;
      bytes = Buffer.from(image.dataUrl.slice(JPEG_PREFIX.length), 'base64');
    }
    signal.throwIfAborted();
    const result = await descriptor(bytes);
    signal.throwIfAborted();
    return result;
  }

  if (!target.hasPreview) invalid('这张照片没有可用于比较的 JPEG 缩略图。');
  if (!candidates.length) return { assetIds: [], compared: 0 };
  const reference = await read(target);
  if (!reference) invalid('这张照片没有可用于比较的 JPEG 缩略图。');
  const scores = [];
  // Match the two host thumbnail readers. Never enqueue the entire pool.
  for (let i = 0; i < candidates.length; i += 2) {
    const pair = await Promise.all(candidates.slice(i, i + 2).map(async ({ row }) => {
      try {
        const values = await read(row);
        if (!values) return null;
        const distance = values.reduce((sum, value, j) => sum + Math.abs(value - reference[j]), 0);
        return { id: row.assetId, distance };
      } catch (error) {
        signal.throwIfAborted();
        // Skip unreadable JPEGs. Preserve scope, identity and permission failures.
        if (error.code && !['INVALID_JPEG', 'UNKNOWN_PREVIEW'].includes(error.code)) throw error;
        return null;
      }
    }));
    scores.push(...pair.filter(Boolean));
  }
  signal.throwIfAborted();
  scores.sort((a, b) => a.distance - b.distance);
  return { assetIds: scores.slice(0, RESULTS).map(item => item.id), compared: scores.length };
}
