import { openLibrary } from './src/host/local-library.js';
import { createPhotoBackend } from './src/host/backend.js';
import { advisePhoto, focusPhotos, describePhotos, visualModelKey, modelStatus, analyzePhotos, attachThumbnail, selectPhotos, planSelection } from './src/host/analysis.js';
import { createRpcHandler } from './src/host/transport.js';
import { PHOTO_GROUPS, PHOTO_PAIRS } from './src/shared/photo-index.js';
import { MARKS } from './src/shared/assets.js';
import { MAX_REVIEW_ITEMS } from './src/host/reviews.js';

export const inject = ['connection', 'storage', 'storage.backend.json', 'tools'];
export async function apply(ctx) {
  // The installed JSON backend uses its configured profile-data root, not the photo directory.
  const storage = ctx.storage.backend.get('json');
  if (!storage.kv) throw new Error('Photograph requires the installed JSON KV storage backend.');
  const unit = await storage.kv.open({ name: 'photograph_marks', version: 1, tables: ['marks'], hasGlobal: false, layout: 'single' });
  let reviewUnit, taskUnit, libraryUnit, library;
  try {
    reviewUnit = await storage.kv.open({ name: 'photograph_reviews', version: 1, tables: ['reviews'], hasGlobal: false, layout: 'single' });
    taskUnit = await storage.kv.open({ name: 'photograph_tasks', version: 1, tables: ['tasks'], hasGlobal: false, layout: 'per-record' });
    libraryUnit = await storage.kv.open({ name: 'photograph_library', version: 1, tables: ['library'], hasGlobal: false, layout: 'single' });
    library = await openLibrary(libraryUnit);
  } catch (error) {
    await Promise.all([unit.close(), reviewUnit?.close(), taskUnit?.close(), libraryUnit?.close()]);
    throw error;
  }
  const backend = createPhotoBackend({
    store: unit, library, modelStatus: () => modelStatus(ctx), reviewStore: reviewUnit, taskStore: taskUnit,
    advisePhoto: input => advisePhoto(ctx, input),
    focusPhotos: input => focusPhotos(ctx, input),
    planSelection: input => planSelection(ctx, input),
    modelKey: () => visualModelKey(ctx), describePhotos: input => describePhotos(ctx, input),
    analyzePhotos: input => analyzePhotos(ctx, input), selectPhotos: input => selectPhotos(ctx, input),
  });
  ctx.effect(() => () => backend.close().then(() => Promise.all([unit.close(), reviewUnit.close(), taskUnit.close(), libraryUnit.close()])));
  // The channel is scoped to this plugin and disposed by Cordis.
  ctx.inject(['webServer'], scope => {
    scope.connection.rpc.handle('/photograph', createRpcHandler(backend));
  });
  // Plain ToolDefinition follows inspected tools.register, ToolSchema and ToolOutputDefinition contracts.
  ctx.effect(() => ctx.tools.register({
    name: 'photograph',
    description: 'Work with the owner-approved photo folder. Call status for the scanId, summarize to count and group, query for paginated EXIF and file evidence, and preview for a thumbnail of one asset. Use propose to stage suggestions for human review. Only the owner UI can authorize folders, confirm reviews, or change manual marks.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['method'],
      properties: {
        method: { type: 'string', enum: ['status', 'summarize', 'query', 'preview', 'getReviews', 'propose', 'getMarks'] },
        scanId: { type: 'string' }, assetId: { type: 'string' },
        filters: { type: 'object', additionalProperties: false, properties: {
          groupBy: { type: 'string', enum: PHOTO_GROUPS }, pair: { type: 'string', enum: PHOTO_PAIRS },
          camera: { type: 'string' }, dateFrom: { type: 'string', description: 'Inclusive EXIF calendar date YYYY-MM-DD' },
          dateTo: { type: 'string', description: 'Inclusive EXIF calendar date YYYY-MM-DD' },
          text: { type: 'string', description: 'Filename contains' }, mark: { type: 'string', enum: MARKS },
        } },
        offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 40 },
        items: { type: 'array', minItems: 1, maxItems: MAX_REVIEW_ITEMS, items: {
          type: 'object', additionalProperties: false, required: ['assetId', 'reason'], properties: {
            assetId: { type: 'string' }, reason: { type: 'string', maxLength: 500 },
            suggestedMark: { type: 'string', enum: ['keep', 'candidate', 'reject'] },
          },
        } },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (args, value) => args.method === 'preview'
        ? [{ type: 'image', attachment: value.attachment }]
        : [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute: async (args, exec) => {
      const value = await backend.dispatch(args, { caller: 'agent', signal: exec.signal });
      if (args.method !== 'preview') return value;
      const attachment = await attachThumbnail(ctx, value);
      exec.signal?.throwIfAborted();
      return { attachment };
    },
  }));
}
