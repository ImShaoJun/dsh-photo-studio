import { execFileSync, spawn } from 'node:child_process';
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { freemem, homedir, tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { photoSettings } from '../shared/adjustments.js';
import { cameraCurves, correctCameraColors } from './camera-tone.js';
import { RAW_FILE_LIMIT } from './decode-raw.js';

function problem(code, message) {
  return Object.assign(new Error(message), { code });
}

function readBundleInfo(file) {
  // Supports XML and binary Info.plist. Never run the candidate app to discover its version.
  return JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], {
    encoding: 'utf8', timeout: 2000, maxBuffer: 128 * 1024, env: { PATH: '/usr/bin:/bin' },
  }));
}

export function macArt({ home = homedir(), statFile = lstatSync, real = realpathSync.native, info = readBundleInfo } = {}) {
  for (const parent of ['/Applications', path.posix.join(home, 'Applications')]) {
    try {
      const bundle = path.posix.join(parent, 'ART.app/Contents');
      const exe = path.posix.join(bundle, 'MacOS/ART-cli');
      const plist = path.posix.join(bundle, 'Info.plist');
      const file = statFile(exe);
      if (!file.isFile() || !(file.mode & 0o111) || real(exe) !== exe ||
          !statFile(plist).isFile() || real(plist) !== plist) continue;
      const data = info(plist);
      const version = data.CFBundleShortVersionString || data.CFBundleVersion;
      const match = /^1\.(\d+)\.\d+(?:[.-][A-Za-z0-9.-]+)?$/.exec(version);
      if (data.CFBundleIdentifier === 'us.pixls.art.ART' && match && Number(match[1]) >= 26) {
        return { exe, version, render: renderArt };
      }
    } catch { /* Missing or incomplete app. Try the other standard application folder. */ }
  }
  return null;
}

// No PATH lookup, client-provided binaries, user profiles or arbitrary CLI switches.
export function installedArt() {
  if (process.platform === 'darwin') return macArt();
  if (process.platform !== 'win32' || !process.env.ProgramFiles) return null;
  const root = path.join(process.env.ProgramFiles, 'ART');
  try {
    const versions = readdirSync(root).filter(v => /^1\.\d+\.\d+$/.test(v) && Number(v.split('.')[1]) >= 26)
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    for (const version of versions) {
      const exe = path.join(root, version, 'ART-cli.exe');
      try {
        if (lstatSync(exe).isFile() && realpathSync.native(exe).toLowerCase() === exe.toLowerCase()) {
          return { exe, version, render: renderArt };
        }
      } catch { /* Skip incomplete installations. */ }
    }
  } catch { /* ART is optional. */ }
  return null;
}

// A partial ART processing profile. Every edit starts from the same source,
// without reading a user's default profile or an adjacent .arp file.
export function artProfile(input, raw, edge, cameraMatch = false) {
  const p = photoSettings(input);
  const point = value => Number(value.toFixed(4));
  const curve = (x, y) => '1;0;0;0.25;' + point(x) + ';0.5;0.5;0.75;' + point(y) + ';1;1;';
  const lightCurve = p.shadows || p.highlights ? curve(0.25 + p.shadows * 0.00135, 0.75 + p.highlights * 0.00135) : '0;';
  const rgb = amount => '1;0;0;0.5;' + point(0.5 + amount * 0.00075) + ';1;1;';
  return [
    '[Version]', 'Version=1045',
    '[Exposure]', 'Enabled=true', 'Compensation=' + p.exposure, 'HLRecovery=' + (raw ? 'Balanced' : 'Off'),
    '[ToneCurve]', 'Enabled=' + !!(raw || p.contrast || p.shadows || p.highlights),
    // Histogram matching owns both tone curves in ART. A separate L curve
    // keeps the user's shadow and highlight adjustments effective.
    ...(cameraMatch && raw ? [
      'HistogramMatching=true', 'CurveMode=Neutral', 'Contrast=' + p.contrast,
      '[Luminance Curve]', 'Enabled=' + !!(p.shadows || p.highlights), 'LCurve=' + lightCurve,
    ] : ['BaseCurve=' + (raw ? 'SCurve' : 'Linear'), 'Contrast=' + p.contrast, 'Curve=' + lightCurve]),
    '[RGB Curves]', 'Enabled=' + !!p.warmth, 'rCurve=' + rgb(p.warmth), 'bCurve=' + rgb(-p.warmth),
    '[Saturation]', 'Enabled=' + !!p.saturation, 'Saturation=' + p.saturation,
    '[Resize]', 'Enabled=true', 'DataSpecified=3', 'AllowUpscaling=false', 'Width=' + edge, 'Height=' + edge,
    '[MetaData]', 'Mode=0', '',
  ].join('\n');
}

// A small display-referred sample of the actual ART render. This is only a
// starting point for a user-requested trial, never a change to RAW defaults.
export async function rawToneAdvice(jpeg, input) {
  const pixels = await sharp(jpeg).resize(160, 160, { fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb').removeAlpha().raw().toBuffer();
  const luma = new Uint32Array(256), peaks = new Uint32Array(256), chroma = new Uint32Array(256);
  for (let i = 0; i < pixels.length; i += 3) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    const peak = Math.max(r, g, b);
    luma[Math.round((54 * r + 183 * g + 19 * b) / 256)]++;
    peaks[peak]++;
    chroma[peak - Math.min(r, g, b)]++;
  }
  function percentile(bins, fraction) {
    let count = 0;
    return bins.findIndex(value => (count += value) >= pixels.length / 3 * fraction);
  }
  const dark = percentile(luma, .05), bright = percentile(luma, .95);
  const peak = percentile(peaks, .99), color = percentile(chroma, .90);
  const p = photoSettings(input);
  const limit = x => Math.max(0, Math.min(1, x));
  // Avoid pushing already-bright red/blue channels, even if luma is low.
  const room = limit((252 - peak) / 36);
  const flat = limit((196 - (bright - dark)) / 80);
  const blacks = limit((dark - 5) / 15);
  const trial = photoSettings({
    ...p,
    exposure: p.exposure + Math.min(0.7, Math.max(0, (204 - bright) / 82)) * room,
    highlights: p.highlights + Math.max(0, -p.highlights) * room * 0.7,
    shadows: p.shadows - Math.min(32, 10 + Math.max(0, p.shadows)) * blacks * flat,
    contrast: p.contrast + 26 * flat * (0.35 + 0.65 * blacks) * (0.55 + 0.45 * room),
    saturation: p.saturation + (color < 8 || p.saturation <= -90 ? 0 : 30 * limit((175 - color) / 78) * room),
  });
  return { luma05: dark, luma95: bright, rgbPeak99: peak, chroma90: color,
    trial: JSON.stringify(trial) === JSON.stringify(p) ? null : trial };
}

export function artEnvironment(exe, cwd, platform = process.platform) {
  if (platform === 'darwin') {
    // Start the bundle's launcher, which locates its own Frameworks. Isolate
    // settings and caches without inheriting credentials or library overrides.
    return { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: cwd, TMPDIR: cwd + '/',
      XDG_CONFIG_HOME: cwd, XDG_CACHE_HOME: cwd, LANG: 'en_US.UTF-8', OMP_NUM_THREADS: '4' };
  }
  const env = { OMP_NUM_THREADS: '4', TEMP: cwd, TMP: cwd, APPDATA: cwd, LOCALAPPDATA: cwd, USERPROFILE: cwd };
  for (const name of ['SystemRoot', 'WINDIR', 'ProgramFiles']) if (process.env[name]) env[name] = process.env[name];
  env.PATH = path.dirname(exe) + ';' + path.join(env.SystemRoot, 'System32');
  return env;
}

async function execute(exe, cwd, args, signal) {
  signal.throwIfAborted();
  const env = artEnvironment(exe, cwd);
  const child = spawn(exe, args, { cwd, env, windowsHide: true, stdio: 'ignore' });
  let timeout = false, failed = false;
  const closed = new Promise(resolve => {
    child.once('error', () => { failed = true; });
    child.once('close', resolve);
  });
  const stop = () => { if (!child.killed) child.kill(); };
  signal.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => { timeout = true; stop(); }, 60000);
  try {
    const code = await closed;
    signal.throwIfAborted();
    if (timeout) throw problem('ART_TIMEOUT', 'ART 处理超时。请重试或切换到快速预览。');
    if (failed || code !== 0) throw problem('ART_FAILED', 'ART 无法处理这张照片，请检查格式或切换到快速预览。');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

export async function renderArt({ exe, read, size, extension, raw, settings, exportCopy, signal, cameraMatch, curves, readReference }) {
  const start = performance.now(), edge = exportCopy ? 4096 : 1440;
  signal.throwIfAborted();
  if (!/^[a-z0-9]{2,5}$/.test(extension) || !Number.isSafeInteger(size) || size < 1 || size > RAW_FILE_LIMIT) {
    throw problem('ART_LIMIT', 'ART 只处理 80 MiB 以内的单张照片。');
  }
  if (freemem() < Math.max(512 * 1024 * 1024, size * 16)) throw problem('ART_LIMIT', '当前可用内存不足，请稍后重试。');
  const dir = await mkdtemp(path.join(tmpdir(), 'photograph-art-'));
  try {
    const name = 'source.' + extension;
    const file = await open(path.join(dir, name), 'wx', 0o600);
    try {
      for (let offset = 0; offset < size;) {
        signal.throwIfAborted();
        const block = await read(offset, Math.min(size - offset, 1024 * 1024));
        if (!block?.length) throw new Error('Missing input');
        await file.writeFile(block);
        offset += block.length;
      }
    } finally { await file.close(); }
    async function develop(tone, maxEdge, outputName) {
      await writeFile(path.join(dir, 'edit.arp'), artProfile(tone, raw, maxEdge, cameraMatch));
      await execute(exe, dir, ['-q', '-p', 'edit.arp', '-o', outputName, '-j97', '-js3', '-c', name], signal);
      const output = path.join(dir, outputName);
      if ((await stat(output)).size > 32 * 1024 * 1024) throw new Error('Large output');
      return readFile(output);
    }
    const tone = photoSettings(settings);
    const bytes = await develop(tone, edge, 'photo.jpg');
    let neutralPreview;
    if (cameraMatch && !curves) {
      // Fit once from a zero-adjustment RAW preview, never from a user's
      // current edit. Reopening a saved edit may need this extra pass.
      const neutral = !exportCopy && Object.values(tone).every(v => v === 0)
        ? bytes : await develop({}, 1440, 'neutral.jpg');
      curves = await cameraCurves(neutral, await readReference());
      // A cold, edited preview already paid for the zero-settings pass.
      // Keep its finished JPEG for comparison, never the raw CLI output.
      if (!exportCopy && neutral !== bytes) neutralPreview = await finish(neutral, photoSettings());
    }
    async function finish(input, params) {
      signal.throwIfAborted();
      // Re-encode to strip original metadata and the temporary file paths.
      let image = sharp(input, { limitInputPixels: edge * edge })
        .autoOrient().resize(edge, edge, { fit: 'inside', withoutEnlargement: true });
      if (cameraMatch) image = await correctCameraColors(image, curves, params.saturation, signal);
      const { data, info } = await image
        .jpeg({ quality: exportCopy ? 94 : 90, chromaSubsampling: '4:4:4' }).toBuffer({ resolveWithObject: true });
      signal.throwIfAborted();
      const advice = raw && !exportCopy ? await rawToneAdvice(data, params) : undefined;
      signal.throwIfAborted();
      return { bytes: data, width: info.width, height: info.height, advice };
    }
    const frame = await finish(bytes, tone);
    return { ...frame, curves, neutralPreview, elapsedMs: Math.round(performance.now() - start) };
  } catch (e) {
    signal.throwIfAborted();
    if (e.code?.startsWith('ART_') || e.code === 'FILE_CHANGED') throw e;
    throw problem('ART_FAILED', 'ART 未能生成图片，请检查可用空间或切换到快速预览。');
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
