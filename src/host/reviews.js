import { createHash, randomUUID } from 'node:crypto';

export const MAX_REVIEW_ITEMS = 20;

export function reviewSignature(scope, row) {
  return createHash('sha256').update(row.files.map(file => scope.stats.get(file.id)).join('\0')).digest('hex');
}

export function createReviewActions({ store, scope, transact, fail, safeDirectory, checkedStat }) {
  async function list(selected) {
    const stored = (await store.loadAll()).tables?.reviews?.[selected.key];
    return Array.isArray(stored) ? stored : [];
  }

  async function propose(args, caller, signal) {
    const selected = scope(args);
    if (!Array.isArray(args.items) || !args.items.length || args.items.length > MAX_REVIEW_ITEMS) {
      fail('INVALID_REVIEW', 'Choose between 1 and 20 indexed assets.');
    }
    const source = caller === 'agent' ? 'agent' : 'user';
    const ids = new Set();
    const items = args.items.map(item => {
      const row = selected.byAsset.get(item?.assetId);
      if (!row || ids.has(row.assetId) || typeof item.reason !== 'string' || !item.reason.trim() || item.reason.length > 500 ||
          (item.suggestedMark !== undefined && (source === 'user' || !['keep', 'candidate', 'reject'].includes(item.suggestedMark)))) {
        fail('INVALID_REVIEW', 'Use unique indexed asset IDs, brief reasons and optional Agent suggested marks.');
      }
      ids.add(row.assetId);
      return { assetId: row.assetId, name: row.name, signature: reviewSignature(selected, row), reason: item.reason.trim(),
        ...(item.suggestedMark ? { suggestedMark: item.suggestedMark } : {}) };
    }).sort((a, b) => a.assetId.localeCompare(b.assetId));
    return transact(async () => {
      const reviews = await list(selected);
      signal.throwIfAborted();
      scope(args);
      const existing = reviews.find(review => review.status === 'pending' && review.source === source &&
        JSON.stringify(review.items) === JSON.stringify(items));
      if (existing) return { review: existing, reviews };
      const pending = reviews.filter(review => review.status === 'pending');
      if (pending.length >= 30) fail('REVIEW_LIMIT', 'Resolve pending photo reviews before adding more.');
      const review = { id: randomUUID(), status: 'pending', source, items, createdAt: new Date().toISOString() };
      const next = [review, ...pending, ...reviews.filter(row => row.status !== 'pending').slice(0, 69)];
      await store.putRecord('reviews', selected.key, next);
      return { review, reviews: next };
    });
  }

  async function resolve(args, signal) {
    const selected = scope(args);
    if (!['accepted', 'dismissed'].includes(args.decision)) fail('INVALID_REVIEW', 'Choose accepted or dismissed.');
    return transact(async () => {
      const reviews = await list(selected);
      const review = reviews.find(row => row.id === args.reviewId);
      signal.throwIfAborted();
      scope(args);
      if (!review) fail('UNKNOWN_REVIEW', 'Review was not found.');
      if (review.status !== 'pending') {
        if (review.status !== args.decision) fail('REVIEW_RESOLVED', 'This review is already resolved.');
        return { review, reviews };
      }
      if (args.decision === 'accepted') {
        await safeDirectory(selected.path, signal);
        for (const item of review.items) {
          const row = selected.byAsset.get(item.assetId);
          if (!row || item.signature !== reviewSignature(selected, row)) fail('STALE_REVIEW', 'Review photos changed or are outside this sample.');
          for (const { id } of row.files) await checkedStat(selected, selected.byFile.get(id));
        }
        await safeDirectory(selected.path, signal);
      }
      signal.throwIfAborted();
      scope(args);
      const decided = { ...review, status: args.decision, resolvedAt: new Date().toISOString() };
      const next = reviews.map(row => row.id === decided.id ? decided : row);
      await store.putRecord('reviews', selected.key, next);
      return { review: decided, reviews: next };
    });
  }

  return { list, propose, resolve };
}
