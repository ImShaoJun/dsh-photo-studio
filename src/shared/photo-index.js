export const PHOTO_PAGE_SIZE = 256;
export const PHOTO_GROUPS = ['all', 'date', 'camera', 'pair'];
export const PHOTO_PAIRS = ['paired', 'jpeg-only', 'raw-only', 'ambiguous', 'related'];

export function buildPhotoIndex(catalog, metadata, previews) {
  const files = new Map(catalog.files.map(file => [file.id, file]));
  return catalog.assets.map(asset => {
    const members = asset.fileIds.map(id => files.get(id));
    const jpeg = members.find(file => file.kind === 'jpeg');
    const raw = members.find(file => file.kind === 'raw');
    const pair = asset.issues.includes('ambiguous-raw-stem') ? 'ambiguous'
      : raw && jpeg ? 'paired' : jpeg ? 'jpeg-only' : raw ? 'raw-only' : 'related';
    const preview = previews[asset.id];
    const metadataFileId = preview?.source === 'rw2-embedded' ? preview.fileId : jpeg?.id ?? null;
    const exif = metadataFileId ? metadata.get(metadataFileId) ?? { status: 'missing' } : { status: 'no-jpeg' };
    const model = exif.model ?? '';
    const make = exif.make ?? '';
    const camera = make && model && !model.toLowerCase().startsWith(make.toLowerCase())
      ? `${make} ${model}` : model || make || null;
    return {
      assetId: asset.id, name: files.get(asset.primaryFileId).name,
      files: members.map(({ id, name, kind }) => ({ id, name, kind })),
      pair, camera, capturedAt: exif.capturedAt ?? null, metadata: exif,
      metadataFileId, hasPreview: Boolean(preview), previewSource: preview?.source ?? null,
    };
  });
}

export function queryPhotoIndex(index, marks = {}, query = {}, visualNotes) {
  const { text, camera, pair, dateFrom, dateTo, mark, groupBy = 'all' } = query;
  const search = text?.trim().toLowerCase();
  const words = search?.split(/\s+/);
  function matches(row) {
    if (!search || row.files.some(file => file.name.toLowerCase().includes(search))) return true;
    // This map is supplied only by the owner UI, never attached to agent query rows.
    const note = visualNotes?.get(row.assetId)?.join(' ').toLowerCase();
    return note && words.every(word => note.includes(word));
  }
  const rows = index.filter(row => {
    const date = row.capturedAt?.slice(0, 10);
    return matches(row) &&
      (!camera || row.camera?.toLowerCase() === camera.toLowerCase()) &&
      (!pair || row.pair === pair) &&
      (!dateFrom || (date && date >= dateFrom)) &&
      (!dateTo || (date && date <= dateTo)) &&
      (!mark || (marks[row.assetId] ?? 'unmarked') === mark);
  });
  rows.sort((a, b) =>
    (b.capturedAt ?? '').localeCompare(a.capturedAt ?? '') || a.name.localeCompare(b.name) || a.assetId.localeCompare(b.assetId));
  const groups = new Map();
  for (const row of rows) {
    const key = groupBy === 'date' ? row.capturedAt?.slice(0, 10) ?? null
      : groupBy === 'camera' ? row.camera : groupBy === 'pair' ? row.pair : 'all';
    if (!groups.has(key)) groups.set(key, { key, count: 0, jpegOnly: 0, assetIds: [] });
    const group = groups.get(key);
    group.count++;
    group.jpegOnly += Number(row.pair === 'jpeg-only');
    group.assetIds.push(row.assetId);
  }
  const counts = Object.fromEntries(PHOTO_PAIRS.map(key => [key, 0]));
  rows.forEach(row => counts[row.pair]++);
  return {
    total: rows.length, counts,
    cameras: new Set(rows.map(row => row.camera).filter(Boolean)).size,
    dates: new Set(rows.map(row => row.capturedAt?.slice(0, 10)).filter(Boolean)).size,
    unknownDate: rows.filter(row => !row.capturedAt).length,
    groups: [...groups.values()], rows,
  };
}
