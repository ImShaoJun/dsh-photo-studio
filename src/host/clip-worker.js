import { parentPort, workerData } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { availableParallelism } from 'node:os';
import sharp from 'sharp';
import * as ort from 'onnxruntime-node';
import { verifyModel } from './clip-model.js';

const { directory } = workerData;
const options = {
  executionProviders: ['cpu'], executionMode: 'sequential', interOpNumThreads: 1,
  intraOpNumThreads: Math.max(1, Math.min(6, Math.floor(availableParallelism() / 2))),
};
const model = side => ort.InferenceSession.create(join(directory, 'cn_clip_' + side + '.onnx'), options);
const pixels = 224 * 224;
const colors = [0.48145466, 0.4578275, 0.40821073].map((mean, c) =>
  Float32Array.from({ length: 256 }, (_, i) => (i / 255 - mean) / [0.26862954, 0.26130258, 0.27577711][c]));
let vision, text, vocab, verified;

function vector(values, offset) {
  const output = values.slice(offset, offset + 512);
  let square = 0;
  for (const value of output) square += value * value;
  if (output.length !== 512 || !(square > 0) || !Number.isFinite(square)) throw new Error('Invalid embedding.');
  const divisor = Math.sqrt(square);
  for (let i = 0; i < output.length; i++) output[i] /= divisor;
  return output;
}

async function encodeImages(images) {
  vision ??= await model('vision');
  const data = new Float32Array(images.length * pixels * 3);
  await Promise.all(images.map(async (image, i) => {
    const raw = await sharp(image).resize(224, 224, { fit: 'fill', kernel: 'cubic' })
      .toColourspace('srgb').removeAlpha().raw().toBuffer();
    if (raw.length !== pixels * 3) throw new Error('Invalid RGB frame.');
    for (let c = 0; c < 3; c++) {
      const base = (i * 3 + c) * pixels, lut = colors[c];
      for (let j = 0; j < pixels; j++) data[base + j] = lut[raw[j * 3 + c]];
    }
  }));
  const result = await vision.run({ pixel_values: new ort.Tensor('float32', data, [images.length, 3, 224, 224]) });
  return images.map((_, i) => vector(result.image_features.data, i * 512));
}

async function encodeText(query) {
  if (!vocab) {
    const words = await readFile(join(directory, 'vocab.txt'), 'utf8');
    vocab = new Map(words.replace(/^\uFEFF/, '').split(/\r?\n/).map((word, i) => [word, i]));
  }
  text ??= await model('text');
  const tokens = wordPieces(query, vocab);
  const ids = new BigInt64Array(52), mask = new BigInt64Array(52);
  tokens.forEach((id, i) => { ids[i] = BigInt(id); mask[i] = 1n; });
  const tensor = data => new ort.Tensor('int64', data, [1, 52]);
  const result = await text.run({ input_ids: tensor(ids), attention_mask: tensor(mask) });
  return vector(result.text_features.data, 0);
}

// NFD + lower case, one token per Han character or punctuation mark,
// longest WordPiece match for Latin terms. The exported graph has 52 slots.
function wordPieces(query, dictionary) {
  const ids = [dictionary.get('[CLS]')];
  const clean = query.toLowerCase().normalize('NFD').replace(/\p{Mn}/gu, '');
  for (const word of clean.match(/[a-z0-9]+|[^\s\p{C}]/gu) ?? []) {
    const pieces = [];
    let start = 0;
    while (start < word.length) {
      let end = word.length, id;
      while (end > start) {
        id = dictionary.get((start ? '##' : '') + word.slice(start, end));
        if (id !== undefined) break;
        end--;
      }
      if (end === start) break;
      pieces.push(id);
      start = end;
    }
    if (start < word.length) ids.push(dictionary.get('[UNK]'));
    else ids.push(...pieces);
    if (ids.length >= 51) break;
  }
  return [...ids.slice(0, 51), dictionary.get('[SEP]')];
}

parentPort.on('message', async message => {
  try {
    if (message.close) {
      await Promise.all([vision?.release(), text?.release()]);
      parentPort.close();
      return;
    }
    if (!verified) {
      await verifyModel(directory);
      verified = true;
    }
    const result = message.images ? await encodeImages(message.images) : await encodeText(message.query);
    parentPort.postMessage({ result });
  } catch (error) {
    parentPort.postMessage({ error: error.message });
  }
});
