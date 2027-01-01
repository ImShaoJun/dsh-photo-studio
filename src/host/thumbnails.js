import sharp from 'sharp';

export async function createThumbnail(bytes, signal) {
  signal.throwIfAborted();
  // Keep the input as a validated buffer. libvips can shrink JPEGs during decode.
  const image = await sharp(bytes, { limitInputPixels: 100_000_000 })
    .autoOrient()
    .resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 76 })
    .timeout({ seconds: 15 })
    .toBuffer();
  signal.throwIfAborted();
  return image;
}
