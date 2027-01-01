import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { jpegArchive, jpegPart } from '../src/shared/jpeg-zip.js';
import { outputSource, outputFilename } from '../src/shared/delivery.js';
import { selectionManifest } from '../src/shared/manifest.js';
import { sample } from '../src/shared/sample.js';

test('filtered manifests skip unavailable files and retain confirmed order numbers', () => {
  const byId = new Map(sample.index.map(row => [row.assetId, row]));
  const task = { confirmedId: 'a', versions: [{ id: 'a', items: [sample.index[1],sample.index[2]] }] };
  const files = selectionManifest(task, byId, 'D:\\Shoot', 'raw');
  assert.equal(files.count, 1);
  assert.equal(files.csv.split('\r\n').length, 2);
  assert.match(files.csv, /"2","DSC_1932.ARW"/);
  assert.equal(files.paths, 'D:\\Shoot\\DSC_1932.ARW');
  assert.equal(selectionManifest(task, byId, '/Volumes/照片/海岸', 'raw').paths, '/Volumes/照片/海岸/DSC_1932.ARW');
});

test('unchanged photos use a checked JPEG where possible and saved edits cannot silently change source', () => {
  const raw = { files: [{ kind: 'raw', name: 'A.RW2' }] };
  const camera = { ...raw, previewSource: 'rw2-embedded', hasPreview: true };
  assert.equal(outputSource(raw).source, 'raw');
  assert.equal(outputSource(camera).source, 'embedded');
  assert.equal(outputSource(camera, null, false, 'art-camera').source, 'camera');
  assert.equal(outputSource(sample.index[0], null, true).source, 'jpeg');
  assert.equal(outputSource(sample.index[0], null, true, 'art').valid, false);
  const saved = outputSource(camera, { saved: {}, savedEngine: 'art-camera' }, false, 'quick');
  assert.equal(saved.engine, 'art-camera');
  assert.deepEqual(saved.choices, []);
  assert.equal(outputSource(raw, { saved: {}, savedEngine: 'quick' }).valid, false);
});

test('JPEG archive preserves order, UTF-8 names and exact bytes, with valid directory offsets and CRC', async () => {
  const bytes = [Uint8Array.of(255,216,1,255,217), Uint8Array.of(255,216,2,3,255,217)];
  const entries = bytes.map((data, i) => jpegPart(outputFilename('海边.RW2', i), data));
  const zip = Buffer.from(await jpegArchive(entries).arrayBuffer());
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  assert.equal(zip.readUInt16LE(end + 10), 2);
  let cursor = zip.readUInt32LE(end + 16);
  for (const [i, expected] of bytes.entries()) {
    assert.equal(zip.readUInt32LE(cursor), 0x02014b50);
    const offset = zip.readUInt32LE(cursor + 42), length = zip.readUInt16LE(cursor + 28);
    assert.equal(zip.readUInt32LE(offset), 0x04034b50);
    assert.equal(zip.readUInt16LE(offset + 6), 0x800);
    assert.equal(zip.readUInt32LE(cursor + 16), crc32(expected));
    assert.equal(zip.readUInt32LE(offset + 14), crc32(expected));
    const start = offset + 30 + length;
    assert.equal(zip.toString('utf8',offset + 30,start), '0' + (i + 1) + '-海边.jpg');
    assert.deepEqual(zip.subarray(start,start + expected.length), Buffer.from(expected));
    cursor += 46 + length;
  }
  assert.equal(cursor,end);
  assert.doesNotMatch(outputFilename('../dir\\foo:bar?.jpg', 2), /[\\/:?]/);
  assert.throws(() => jpegPart('../bad.jpg', bytes[0]));
  assert.throws(() => jpegArchive([]));
});
