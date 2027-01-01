import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { cameraCurves, correctCameraColors } from '../src/host/camera-tone.js';
import { artProfile, installedArt, rawToneAdvice, renderArt, macArt, artEnvironment } from '../src/host/art.js';

test('macOS selects the official app launcher only, and never inherits the user environment', () => {
  const mac = {
    home: '/Users/test',
    statFile: () => ({ isFile: () => true, mode: 0o755 }),
    real: file => file,
    info: () => ({ CFBundleIdentifier: 'us.pixls.art.ART', CFBundleShortVersionString: '1.26.12' }),
  };
  const exe = '/Applications/ART.app/Contents/MacOS/ART-cli';
  assert.equal(macArt(mac).exe, exe);
  assert.equal(macArt({ ...mac, real: file => file.startsWith('/Applications') ? '/tmp/alias' : file }).exe, mac.home + exe);
  assert.equal(macArt({ ...mac, statFile: () => ({ isFile: () => true, mode: 0o644 }) }), null);
  assert.equal(macArt({ ...mac, info: () => ({ ...mac.info(), CFBundleIdentifier: 'other' }) }), null);
  assert.equal(macArt({ ...mac, info: () => ({ ...mac.info(), CFBundleShortVersionString: '1.25.9' }) }), null);
  assert.equal(macArt({ ...mac, real: () => '/tmp/alias' }), null);
  const env = artEnvironment(exe, '/tmp/preview', 'darwin');
  assert.equal(env.HOME, '/tmp/preview');
  assert.equal(env.TMPDIR, '/tmp/preview/');
  assert.equal(env.DYLD_LIBRARY_PATH, undefined);
  assert.equal(env.PATH, '/usr/bin:/bin:/usr/sbin:/sbin');
});

test('ART profiles permit only the six controls and fix the output geometry', () => {
  const settings = { exposure: 200, saturation: -900, shadows: 35, highlights: -64, warmth: 55,
    contrast: '15\n[Film Simulation]\nEnabled=true', exe: 'ignore.exe', profile: 'do-not-load.arp' };
  const data = artProfile(settings, true, 1440);
  assert.doesNotMatch(data, /Film Simulation|ignore|do-not-load/);
  assert.match(data, /Compensation=2\n/);
  assert.match(data, /Saturation=-100\n/);
  assert.match(data, /Contrast=0\n/);
  assert.match(data, /Width=1440\nHeight=1440/);
  assert.match(data, /HLRecovery=Balanced/);
  assert.match(data, /0.25;0.2973;0.5;0.5;0.75;0.6636/);
  assert.match(data, /rCurve=1;0;0;0.5;0.5413/);
  assert.match(artProfile({}, false, 4096), /BaseCurve=Linear/);
});

test('invalid ART sources and cancelled calls stop before staging image bytes', async () => {
  const args = { read: () => assert.fail('unexpected read'), signal: new AbortController().signal, extension: 'jpg' };
  await assert.rejects(renderArt({ ...args, size: 81 * 1024 * 1024 }), { code: 'ART_LIMIT' });
  await assert.rejects(renderArt({ ...args, size: 10, extension: '../bad' }), { code: 'ART_LIMIT' });
  await assert.rejects(renderArt({ ...args, size: 10, signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('camera matching leaves the RAW tone curve to ART and places manual highlights and shadows on luminance', () => {
  const settings = { highlights: -40, shadows: 30, contrast: 12 };
  const matched = artProfile(settings, true, 1440, true);
  assert.match(matched, /HistogramMatching=true/);
  assert.match(matched, /Contrast=12/);
  assert.match(matched, /\[Luminance Curve\]\nEnabled=true\nLCurve=1;0;0;0.25;0.2905;0.5;0.5;0.75;0.696;/);
  assert.doesNotMatch(matched, /^Curve=/m);
  assert.doesNotMatch(artProfile(settings, true, 4096), /HistogramMatching/);
  assert.doesNotMatch(artProfile(settings, false, 4096, true), /HistogramMatching/);
});

test('camera curves follow the reference, preserve endpoints and never colorize a monochrome edit', async () => {
  const ramp = async (tint, width = 256) => {
    const source = Buffer.alloc(width * 16 * 3);
    for (let i = 0; i < source.length; i += 3) {
      const v = Math.floor(i / 3) % width;
      source[i] = Math.min(255, v + tint);
      source[i + 1] = v;
      source[i + 2] = Math.max(0, v - tint);
    }
    return sharp(source, { raw: { width, height: 16, channels: 3 } }).png().toBuffer();
  };
  const neutral = await ramp(0);
  const curves = await cameraCurves(neutral, await ramp(15));
  assert.equal(curves.length, 3);
  for (const curve of curves) {
    assert.equal(curve[0], 0);
    assert.equal(curve[255], 255);
    assert.ok(curve.every((v, i) => !i || v >= curve[i - 1]));
  }
  assert.ok(curves[0][128] > 135 && curves[2][128] < 120);
  assert.equal(curves[1][128], 128);
  const apply = async (sat, signal = new AbortController().signal) =>
    (await correctCameraColors(sharp(neutral), curves, sat, signal)).raw().toBuffer();
  const colored = await apply(0);
  assert.ok(colored[384] > colored[386]);
  const mono = await apply(-100);
  assert.equal(mono[384], mono[386]);
  await assert.rejects(apply(0, AbortSignal.abort()), { name: 'AbortError' });
  const blank = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#808080' } }).png().toBuffer();
  assert.ok((await cameraCurves(blank, neutral)).every(c => c.every((x, i) => x === i)));
});

test('RAW tone trial works from the visible render, avoids channel clipping pressure and protects monochrome edits', async () => {
  const simulate = async (color, settings) => {
    const jpg = await sharp({ create: { width: 360, height: 240, channels: 3, background: color } }).jpeg().toBuffer();
    return rawToneAdvice(jpg, settings);
  };
  const prior = { exposure: 0, contrast: 12, saturation: -12, warmth: 3, highlights: -42, shadows: 25 };
  const flat = await simulate('#975238', prior);
  assert.ok(flat.trial.exposure > 0.3 && flat.trial.exposure <= 0.7);
  assert.ok(flat.trial.contrast > prior.contrast && flat.trial.saturation > prior.saturation);
  assert.ok(flat.trial.highlights > prior.highlights && flat.trial.shadows < prior.shadows);
  assert.equal(flat.trial.warmth, 3);
  assert.equal(prior.exposure, 0);
  const red = await simulate('#ff0000', prior);
  assert.ok(red.rgbPeak99 >= 252);
  assert.equal(red.trial.exposure, 0);
  assert.equal(red.trial.saturation, prior.saturation);
  const mono = await simulate('#777777', { saturation: -100, contrast: 95 });
  assert.equal(mono.trial.saturation, -100);
  assert.equal(mono.trial.contrast, 100);
});

const local = installedArt();
test('installed ART renders and exports a synthetic image with the requested tone and no EXIF', { skip: !local }, async () => {
  const jpeg = await sharp({ create: { width: 1800, height: 1200, channels: 3, background: '#606060' } })
    .withMetadata().jpeg().toBuffer();
  const render = (settings, exportCopy = false) => local.render({ exe: local.exe, extension: 'jpg',
    read: (offset, length) => jpeg.subarray(offset, offset + length), size: jpeg.length,
    settings, exportCopy, signal: new AbortController().signal });
  const before = await render({});
  const settings = { warmth: 45, exposure: 0.8 };
  const after = await render(settings);
  const exported = await render(settings, true);
  assert.equal(before.width, 1440);
  assert.equal(exported.width, 1800);
  assert.equal((await sharp(exported.bytes).metadata()).exif, undefined);
  const mean = async frame => (await sharp(frame.bytes).stats()).channels.map(c => c.mean);
  const a = await mean(before), b = await mean(after), c = await mean(exported);
  assert.ok(b[1] > a[1] + 5 && b[0] > b[2] + 5);
  assert.ok(b.every((value, i) => Math.abs(value - c[i]) < 3));
});
