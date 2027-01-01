import sharp from 'sharp';
const SIDE = 8;

// Compare the spatial distribution of color and the direction of light/dark edges.
// The descriptor stays in this request and contains no filenames or EXIF.
export async function descriptor(bytes) {
  if (!bytes || bytes.length < 3 || bytes.readUIntBE(0, 3) !== 0xffd8ff) return null;
  const pixels = await sharp(bytes, { limitInputPixels: 640 * 640 })
    .autoOrient().resize(SIDE, SIDE, { fit: 'fill' }).toColourspace('srgb').raw().toBuffer();
  const values = [...pixels], light = [];
  for (let i = 0; i < SIDE * SIDE; i++) {
    const p = 3 * i;
    light[i] = 0.299 * pixels[p] + 0.587 * pixels[p + 1] + 0.114 * pixels[p + 2];
    if (i % SIDE) values.push(light[i] - light[i - 1]);
    if (i >= SIDE) values.push(light[i] - light[i - SIDE]);
  }
  return values;
}

// A local comparison hint. It cannot determine facial expressions or critical focus.
export async function extractFeatures(bytes) {
  const values = await descriptor(bytes);
  if (!values) return null;
  const data = await sharp(bytes, { limitInputPixels: 640 * 640 }).resize(96, 96, { fit: 'fill' }).greyscale().raw().toBuffer();
  let edges = 0, clipped = 0;
  for (let i = 0; i < data.length; i++) {
    if (i % 96) edges += Math.abs(data[i] - data[i - 1]);
    if (i >= 96) edges += Math.abs(data[i] - data[i - 96]);
    if (data[i] < 6 || data[i] > 249) clipped++;
  }
  return { values: values.map(Math.round), score: (edges - clipped * 40) / data.length };
}
