import test from 'node:test';
import assert from 'node:assert/strict';
import { groupPhotoFiles, normalizeWindowsPath, createMarkState, setAssetMark } from '../src/shared/assets.js';

const files = (...paths) => paths.map((path, i) => ({ id: `f${i}`, path }));
function conserved(catalog, count) {
  const owned = catalog.assets.flatMap(a => a.fileIds);
  assert.equal(catalog.files.length, count);
  assert.equal(owned.length, count);
  assert.equal(new Set(owned).size, count);
  assert.deepEqual([...owned].sort(), catalog.files.map(f => f.id).sort());
}

test('Windows case, separators and dot segments normalize; RAW+JPEG merge', () => {
  assert.equal(normalizeWindowsPath('D:\\Pictures\\Trip\\..\\Trip\\IMG.CR3'), 'd:/pictures/trip/img.cr3');
  assert.equal(normalizeWindowsPath('\\\\SERVER\\Share\\IMG.JPG'), '//server/share/img.jpg');
  const c = groupPhotoFiles(files('D:\\Pictures\\Trip\\IMG.CR3', 'd:/pictures/trip/./img.JPEG'));
  assert.equal(c.assets.length, 1);
  assert.equal(c.assets[0].primaryFileId, 'f1');
  assert.equal(c.assets[0].source, 'mock');
  assert.equal(c.files[0].name, 'IMG.CR3');
  assert.equal(c.files[1].name, 'img.JPEG');
  conserved(c, 2);
});

test('different folders, sibling prefixes and sources never merge', () => {
  const c = groupPhotoFiles([
    ...files('D:/Pictures/A/IMG.CR3', 'D:/Pictures/B/IMG.JPG', 'D:/Pictures/AB/IMG.JPG'),
    { id: 'real', path: 'D:/Pictures/A/IMG.JPG', source: 'real' }
  ]);
  assert.equal(c.assets.length, 4);
  conserved(c, 4);
});

test('base and full-RAW-filename sidecars link to merged asset but stay visible', () => {
  const c = groupPhotoFiles(files('D:/P/A.CR3', 'D:/P/a.jpg', 'D:/P/a.cr3.xmp', 'D:/P/A.xmp', 'D:/P/A.arp'));
  assert.equal(c.assets.length, 4);
  assert.equal(c.relations.length, 3);
  for (const relation of c.relations) {
    assert.equal(relation.status, 'pending');
    assert.deepEqual(relation.assetIds, [c.assets[0].id]);
  }
  conserved(c, 5);
});

test('orphans and unknowns remain visible, with no cross-folder association', () => {
  const c = groupPhotoFiles(files('D:/A/one.CR3', 'D:/B/one.xmp', 'D:/A/lost.arp', 'D:/A/notes.txt', 'D:/A/noextension'));
  assert.equal(c.assets.length, 5);
  assert.equal(c.counts.orphans, 2);
  assert.equal(c.files.filter(f => f.kind === 'unknown').length, 2);
  assert.ok(c.relations.every(r => r.assetIds.length === 0));
  conserved(c, 5);
});

test('multiple RAW same stem surfaces ambiguity; full filename still disambiguates', () => {
  const c = groupPhotoFiles(files('D:/P/a.cr3', 'D:/P/a.nef', 'D:/P/a.jpg', 'D:/P/a.xmp', 'D:/P/a.cr3.xmp'));
  assert.equal(c.assets.length, 5);
  assert.ok(c.issues.some(i => i.code === 'ambiguous-raw-stem'));
  assert.equal(c.relations[0].status, 'ambiguous');
  assert.equal(c.relations[0].assetIds.length, 3);
  assert.equal(c.relations[1].status, 'pending');
  assert.deepEqual(c.relations[1].assetIds, ['asset:f0']);
  conserved(c, 5);
});

test('PSD and enhanced DNG are pending derivatives, never useless duplicates', () => {
  const c = groupPhotoFiles(files('D:/P/a.cr3', 'D:/P/a.jpg', 'D:/P/a.psd', 'D:/P/a-Enhanced-NR.dng', 'D:/P/a-edited.psd'));
  assert.equal(c.assets.length, 4);
  assert.equal(c.files.filter(f => f.kind === 'derivative').length, 3);
  assert.ok(c.relations.every(r => r.status === 'pending' && r.assetIds[0] === 'asset:f0'));
  assert.ok(!JSON.stringify(c).includes('useless'));
  conserved(c, 5);
});

test('ordinary DNG may be original RAW; unmarked same-stem CR3/DNG is ambiguous', () => {
  const c = groupPhotoFiles(files('D:/P/a.dng', 'D:/P/a.jpg', 'D:/P/b.cr3', 'D:/P/b.dng'));
  assert.equal(c.files[0].kind, 'raw');
  assert.equal(c.files[0].enhancedHint, false);
  assert.equal(c.assets[0].fileIds.length, 2);
  assert.equal(c.assets.length, 3);
  assert.ok(c.issues.some(i => i.code === 'ambiguous-raw-stem'));
  conserved(c, 4);
});

test('explicit enhanced metadata only marks that DNG and retains original metadata', () => {
  const c = groupPhotoFiles([{ id: 'raw', path: 'D:/P/a.cr3' }, { id: 'enhanced', path: 'D:/P/a.dng', enhanced: true }], { source: 'real' });
  assert.equal(c.files[1].kind, 'derivative');
  assert.equal(c.relations[0].status, 'pending');
  assert.equal(c.files[1].enhanced, true);
  assert.equal(c.assets[0].source, 'real');
  conserved(c, 2);
});

test('inputs unchanged, source records deeply copied and frozen; marks separate', () => {
  const input = [{ id: 'x', path: 'D:/P/a.jpg', metadata: { camera: 'Mock' } }];
  const before = JSON.stringify(input);
  const c = groupPhotoFiles(input);
  assert.equal(JSON.stringify(input), before, 'grouping must not mutate inputs');
  input[0].metadata.camera = 'Changed';
  assert.equal(c.files[0].metadata.camera, 'Mock');
  assert.ok(Object.isFrozen(c.files[0].metadata));
  const unchanged = groupPhotoFiles(files('D:/P/a.jpg'));
  assert.equal(unchanged.files[0].path, 'D:/P/a.jpg');
  const state = createMarkState('real');
  const next = setAssetMark(state, c.assets[0].id, 'keep');
  assert.deepEqual(state.marks, {});
  assert.equal(next.marks[c.assets[0].id], 'keep');
  assert.deepEqual(setAssetMark(next, c.assets[0].id, 'unmarked').marks, {});
  assert.equal('mark' in c.files[0], false);
  assert.equal('mark' in c.assets[0], false);
  assert.throws(() => setAssetMark(next, 'x', 'delete'), TypeError);
});

test('physical count conserved for mixed files including repeated paths', () => {
  const c = groupPhotoFiles(files('D:/P/a.cr3', 'D:/P/a.jpg', 'D:/P/a.xmp', 'D:/P/a.psd', 'D:/P/a-Enhanced.dng', 'D:/P/a.txt', 'D:/P/a.txt'));
  conserved(c, 7);
  assert.equal(c.files.filter(f => f.path.endsWith('.txt')).length, 2);
});

test('explicit file IDs keep asset identity and preview stable across enumeration order', () => {
  const records = [{ id: 'jpeg', path: 'D:/P/a.jpg' }, { id: 'raw', path: 'D:/P/a.cr3' }, { id: 'sidecar', path: 'D:/P/a.xmp' }];
  const first = groupPhotoFiles(records);
  const second = groupPhotoFiles([...records].reverse());
  const photo = c => c.assets.find(a => a.kind === 'photo');
  assert.equal(photo(first).id, 'asset:raw');
  assert.equal(photo(first).id, photo(second).id);
  assert.equal(photo(first).primaryFileId, photo(second).primaryFileId);
  assert.deepEqual(first.relations[0].assetIds, second.relations[0].assetIds);
});

test('invalid sources, empty paths and duplicate explicit IDs fail explicitly', () => {
  assert.throws(() => groupPhotoFiles([], { source: 'fake' }), TypeError);
  assert.throws(() => groupPhotoFiles([{ path: '' }]), TypeError);
  assert.throws(() => groupPhotoFiles([{ id: 'x', path: 'a.jpg' }, { id: 'x', path: 'b.jpg' }]), TypeError);
});
