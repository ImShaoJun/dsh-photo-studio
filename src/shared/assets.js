// Pure photograph catalog model. No filesystem, host, network, or image access.
const RAW = new Set(['raw', 'cr2', 'cr3', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'raf', 'orf', 'rw2', 'pef', 'srw', '3fr', 'fff', 'iiq', 'rwl', 'dng']);
const JPEG = new Set(['jpg', 'jpeg']);
const SIDECAR = new Set(['xmp', 'arp']);
export const MARKS = Object.freeze(['unmarked', 'keep', 'candidate', 'reject']);

/** Windows comparison key; case-insensitive, separator- and dot-normalized. No IO. */
export function normalizeWindowsPath(path) {
  if (typeof path !== 'string' || !path.trim()) throw new TypeError('A nonempty path is required');
  const value = path.replaceAll('\\', '/');
  const prefix = value.startsWith('//') ? '//' : value.startsWith('/') ? '/' : '';
  const segments = [];
  for (const part of value.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && segments.length && segments.at(-1) !== '..' && !segments.at(-1).endsWith(':')) segments.pop();
    else if (part !== '..' || (!prefix && !segments.at(-1)?.endsWith(':'))) segments.push(part);
  }
  return (prefix + segments.join('/')).toLowerCase();
}
function copy(value) {
  if (Array.isArray(value)) return value.map(copy);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copy(v)]));
  return value;
}
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}
function sourceOf(source) {
  if (source !== 'mock' && source !== 'real') throw new TypeError('source must be mock or real');
  return source;
}
function enhancedStem(stem) {
  // Only a naming hint, never a destructive classification or proof of lineage.
  return stem.replace(/[-_ .]*(enhanced(?:[-_ .]*(?:nr|sr))?|denoise(?:d)?|super[-_ .]*resolution|增强|降噪)(?:[-_ .]*\d+)?$/i, '');
}

/**
 * Input: {id?:string,path:string,source?:'mock'|'real',...JSON metadata}[].
 * Every input record is retained once in files and belongs to exactly one asset.
 * Sidecars/derivatives keep their own visible asset and point to candidates by relations.
 * IDs are stable for a fixed input order; supply unique file IDs for durable catalogs.
 */
export function groupPhotoFiles(records, { source = 'mock', posix = false } = {}) {
  sourceOf(source);
  if (!Array.isArray(records)) throw new TypeError('records must be an array');
  const used = new Set();
  const files = records.map((record, index) => {
    if (!record || typeof record !== 'object') throw new TypeError('Invalid file record');
    // POSIX volumes may be case-sensitive. Never merge two names just because
    // a Windows comparison would fold them together.
    const canonicalPath = posix ? record.path : normalizeWindowsPath(record.path);
    const slash = canonicalPath.lastIndexOf('/');
    const canonicalName = canonicalPath.slice(slash + 1);
    // Display the original basename; case folding is only a comparison operation.
    const name = posix ? canonicalName : record.path.replaceAll('\\', '/').split('/').at(-1);
    const dot = canonicalName.lastIndexOf('.');
    const extension = dot > 0 ? canonicalName.slice(dot + 1).toLowerCase() : '';
    const stem = dot > 0 ? canonicalName.slice(0, dot) : canonicalName;
    const id = record.id === undefined ? `file:${index}` : String(record.id);
    if (used.has(id)) throw new TypeError(`Duplicate file id: ${id}`);
    used.add(id);
    const enhancedHint = extension === 'dng' && (record.enhanced === true || enhancedStem(stem) !== stem);
    const kind = SIDECAR.has(extension) ? 'sidecar' : extension === 'psd' || enhancedHint ? 'derivative' : RAW.has(extension) ? 'raw' : JPEG.has(extension) ? 'jpeg' : 'unknown';
    return freeze({ ...copy(record), id, source: sourceOf(record.source ?? source), canonicalPath, directory: canonicalPath.slice(0, Math.max(0, slash)), name, stem, extension, kind, enhancedHint });
  });
  const assets = [], relations = [], issues = [];
  const owner = new Map();
  const scope = file => `${file.source}\u0000${file.directory}\u0000`;
  const groups = new Map();
  function addAsset(members, kind = 'photo', localIssues = []) {
    // Explicit IDs keep a group's identity stable when directory enumeration order changes.
    const identity = [...members].sort((a, b) => (a.kind === 'raw' ? 0 : 1) - (b.kind === 'raw' ? 0 : 1) || a.id.localeCompare(b.id))[0];
    const preview = [...members].sort((a, b) => (a.kind === 'jpeg' ? 0 : 1) - (b.kind === 'jpeg' ? 0 : 1) || a.id.localeCompare(b.id))[0];
    const asset = { id: `asset:${identity.id}`, source: identity.source, kind, stem: identity.stem, directory: identity.directory, fileIds: members.map(f => f.id), primaryFileId: preview.id, issues: localIssues };
    assets.push(asset);
    for (const file of members) owner.set(file.id, asset.id);
    return asset;
  }
  for (const file of files.filter(f => f.kind === 'raw' || f.kind === 'jpeg')) {
    const key = scope(file) + file.stem;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(file);
  }
  for (const members of groups.values()) {
    const rawCount = members.filter(f => f.kind === 'raw').length;
    if (rawCount > 1) {
      const issue = { code: 'ambiguous-raw-stem', fileIds: members.map(f => f.id), message: 'Multiple RAW files share this directory and stem; no automatic merge.' };
      issues.push(issue);
      for (const file of members) addAsset([file], 'photo', [issue.code]);
    } else addAsset(members);
  }
  const byName = new Map();
  for (const members of groups.values()) for (const file of members) {
    const key = scope(file) + (posix ? file.name : file.name.toLowerCase());
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(file);
  }
  for (const file of files.filter(f => f.kind !== 'raw' && f.kind !== 'jpeg')) {
    const own = addAsset([file], file.kind);
    if (file.kind === 'unknown') continue;
    let matches = [];
    if (file.kind === 'sidecar') {
      // IMG.CR3.XMP prefers the exact physical filename over an unrelated stem.
      const key = scope(file) + file.stem;
      matches = byName.get(key) ?? groups.get(key) ?? [];
    } else {
      const candidateStem = enhancedStem(file.stem).replace(/[-_ .]*(edit(?:ed)?|修图)$/i, '');
      matches = groups.get(scope(file) + file.stem) ?? [];
      if (candidateStem !== file.stem) matches = matches.concat(groups.get(scope(file) + candidateStem) ?? []);
    }
    const assetIds = [...new Set(matches.map(f => owner.get(f.id)))];
    const status = assetIds.length > 1 ? 'ambiguous' : assetIds.length ? 'pending' : 'orphan';
    const relation = { fileId: file.id, assetIds, kind: file.kind === 'sidecar' ? 'sidecar-candidate' : 'derivative-candidate', status, reason: assetIds.length ? 'Filename hint only; association requires confirmation.' : 'No same-directory original candidate found.' };
    relations.push(relation);
    own.issues.push(status === 'pending' ? 'pending-association' : `${status}-association`);
    if (status !== 'pending') issues.push({ code: `${status}-association`, fileIds: [file.id], assetIds });
  }
  return freeze({ source, files, assets, relations, issues, counts: { files: files.length, assets: assets.length, pending: relations.filter(r => r.status === 'pending').length, ambiguous: relations.filter(r => r.status === 'ambiguous').length, orphans: relations.filter(r => r.status === 'orphan').length } });
}

/** Marks are plugin state, never written onto source records or grouped assets. */
export function createMarkState(source = 'mock') {
  return freeze({ source: sourceOf(source), marks: {} });
}
export function setAssetMark(state, assetId, mark) {
  if (!MARKS.includes(mark)) throw new TypeError('Invalid asset mark');
  if (typeof assetId !== 'string' || !assetId) throw new TypeError('assetId is required');
  const marks = { ...state.marks };
  if (mark === 'unmarked') delete marks[assetId];
  else Object.defineProperty(marks, assetId, { value: mark, enumerable: true, configurable: true, writable: true });
  return freeze({ source: sourceOf(state.source), marks });
}
