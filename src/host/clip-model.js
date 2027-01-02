import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, mkdtempDisposable, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

// Fixed, individually verified inputs. The UI can choose an import directory,
// never a model URL, ONNX filename, output directory or executable.
const weights = 'https://huggingface.co/felixdu/chinese-clip-vit-base-patch16-onnx/resolve/47080d16c631d8416d2e6b155c59f8fd2c322e98/';
const original = 'https://huggingface.co/OFA-Sys/chinese-clip-vit-base-patch16/resolve/36e679e65c2a2fead755ae21162091293ad37834/';
export const clipFiles = [
  { name: 'cn_clip_vision.onnx', base: weights, size: 345839119, sha: '980020bf226e528a202de26c6a6186df125b74c612b09cfcd797a082e046b628' },
  { name: 'cn_clip_text.onnx', base: weights, size: 409585120, sha: '5ddc2d8971b09acda8063048003d18cca9b587f089a1c0a4df7d35624bd0fcea' },
  { name: 'vocab.txt', base: original, size: 109540, sha: '45bbac6b341c319adc98a532532882e91a9cefc0329aa57bac9ae761c27b291c' },
];
export const modelSize = clipFiles.reduce((n, file) => n + file.size, 0);
export const clipVersion = 'cn-clip-224-cubic-v1:' + clipFiles.map(f => f.sha).join(':');

async function checkDirectory(dir) {
  const stat = await lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid model directory.');
}

async function localFile(dir, file) {
  const path = join(dir, file.name);
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size !== file.size) throw new Error('Invalid model file: ' + file.name);
  return path;
}

export async function installed(dir) {
  try {
    await checkDirectory(dir);
    for (const file of clipFiles) await localFile(dir, file);
    return true;
  } catch { return false; }
}

async function* verified(input, file, progress) {
  const hash = createHash('sha256');
  let length = 0;
  for await (const chunk of input) {
    length += chunk.byteLength;
    if (length > file.size) throw new Error('Unexpected model size.');
    hash.update(chunk);
    progress?.(chunk.byteLength);
    yield chunk;
  }
  if (length !== file.size || hash.digest('hex') !== file.sha) throw new Error('Model verification failed: ' + file.name);
}

export async function verifyModel(dir) {
  await checkDirectory(dir);
  for (const file of clipFiles) {
    const input = createReadStream(await localFile(dir, file));
    for await (const _ of verified(input, file)) { /* verify before passing paths to native code */ }
  }
}

async function download(file, signal, dispatcher) {
  const { fetch } = await import('undici');
  let url = new URL(file.base + file.name);
  for (let i = 0; i < 6; i++) {
    if (url.protocol !== 'https:' || !/(^|\.)(hf\.co|huggingface\.co)$/.test(url.hostname)) {
      throw new Error('Unexpected model destination.');
    }
    const response = await fetch(url, { signal, dispatcher, redirect: 'manual', credentials: 'omit' });
    if (response.ok && response.body) return response.body;
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (response.status < 300 || response.status >= 400 || !location) throw new Error('Download failed: ' + response.status);
    url = new URL(location, url);
  }
  throw new Error('Too many redirects.');
}

export async function installModel(dir, source, signal, progress) {
  if (source) await checkDirectory(source);
  await mkdir(dir, { recursive: true });
  await checkDirectory(dir);
  const staging = await mkdtempDisposable(join(dir, '.install-'));
  let dispatcher;
  try {
    if (!source) {
      const { EnvHttpProxyAgent } = await import('undici');
      dispatcher = new EnvHttpProxyAgent();
    }
    let bytes = 0;
    for (const file of clipFiles) {
      signal.throwIfAborted();
      const input = source ? createReadStream(await localFile(source, file)) : await download(file, signal, dispatcher);
      await pipeline(input, stream => verified(stream, file, n => progress(bytes += n)),
        createWriteStream(join(staging.path, file.name), { flags: 'wx', mode: 0o600 }), { signal });
    }
    signal.throwIfAborted();
    await checkDirectory(dir);
    // All replacements are identical pinned versions. Never expose a partial file.
    for (const file of clipFiles) await rename(join(staging.path, file.name), join(dir, file.name));
  } finally {
    await Promise.allSettled([dispatcher?.destroy(), staging.remove()]);
  }
}

export async function removeModel(dir) {
  try { await checkDirectory(dir); } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const file of clipFiles) await rm(join(dir, file.name), { force: true });
}
