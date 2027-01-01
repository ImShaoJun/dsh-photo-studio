import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { readJpegMetadata } from './exif.js';

export const RAW_FILE_LIMIT = 80 * 1024 * 1024;
export const RAW_PIXEL_LIMIT = 48_000_000;
const worker = fileURLToPath(new URL('./raw-process.js', import.meta.url));

export function rawDecoderInstalled() {
  try {
    createRequire(import.meta.url).resolve('lightdrift-libraw');
    return true;
  } catch { return false; }
}

function problem(code, message) {
  return Object.assign(new Error(message), { code });
}


// Native RAW processing is isolated from the DSH host. Give it no user paths,
// model credentials or arguments from the wire. Its sole input is a checked byte stream.
export async function decodeRaw({ size, read, signal, outputLimit }) {
  signal.throwIfAborted();
  if (!Number.isSafeInteger(size) || size <= 0 || size > RAW_FILE_LIMIT) {
    throw problem('RAW_LIMIT', 'RAW 文件大小超出解码范围。');
  }
  const env = { OMP_NUM_THREADS: '2', VIPS_CONCURRENCY: '2' };
  for (const name of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  const child = spawn(process.execPath, [worker, String(size), String(RAW_PIXEL_LIMIT), String(outputLimit)], {
    stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env,
  });
  const chunks = [];
  let length = 0, error;
  function stop(reason) {
    error ??= reason;
    chunks.length = 0;
    if (!child.killed) child.kill();
  }
  const cancel = () => stop(signal.reason);
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => stop(problem('RAW_TIMEOUT', 'RAW 解码超时，请继续使用预览图。')), 45_000);
  const closed = new Promise(resolve => {
    child.once('error', () => { error ??= problem('RAW_UNAVAILABLE', '无法启动本地 RAW 解码进程。'); });
    child.once('close', resolve);
  });
  child.stdout.on('error', () => stop(problem('RAW_FAILED', '未能读取 RAW 解码结果。')));
  child.stdout.on('data', data => {
    if (error) return;
    length += data.length;
    if (length > outputLimit) stop(problem('RAW_LIMIT', '解码结果超过大图限制。'));
    else chunks.push(data);
  });
  async function* source() {
    const step = 1024 * 1024;
    for (let offset = 0; offset < size; offset += step) {
      if (error) return;
      signal.throwIfAborted();
      const bytes = await read(offset, Math.min(step, size - offset));
      if (error) return;
      signal.throwIfAborted();
      yield bytes;
    }
  }
  try {
    const [exitCode] = await Promise.all([closed, pipeline(source(), child.stdin).catch(e => {
      if (!['EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(e.code)) stop(e);
    })]);
    signal.throwIfAborted();
    if (error) throw error;
    if (exitCode === 2) throw problem('RAW_LIMIT', '分辨率过高或当前可用内存不足，未进行完整解码。');
    if (exitCode === 3) throw problem('RAW_LIMIT', '解码结果超过大图限制。');
    if (exitCode !== 0 || !length) throw problem('RAW_FAILED', '无法解码这张 RAW，可能是相机格式不支持或解码组件不可用。');
    const bytes = Buffer.concat(chunks, length);
    const { width, height } = readJpegMetadata(bytes);
    if (!width || !height || width * height > RAW_PIXEL_LIMIT) throw problem('RAW_FAILED', 'RAW 解码结果无效。');
    return { bytes, width, height };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}
