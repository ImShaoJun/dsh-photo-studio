const sampleShots = [
  ['DSC_1841', 'Sony α7 IV', '2026-11-21T08:14:23', 'ARW', '崖边的松树', 'Pine on the cliff'],
  ['DSC_1876', 'Sony α7 IV', '2026-11-21T08:27:10', null, '拍岸的浪花', 'Breaking waves'],
  ['DSC_1932', 'Sony α7 IV', '2026-11-21T09:05:45', 'ARW', '雾中的灯塔', 'Lighthouse in fog'],
  ['IMG_0521', 'Fujifilm X-T5', '2026-11-22T17:36:04', 'RAF', '晚霞下的渔港', 'Harbor at sunset'],
  ['IMG_0546', 'Fujifilm X-T5', '2026-11-22T17:44:51', 'RAF', '码头的木屋', 'Cabin on the pier'],
  ['IMG_0568', 'Fujifilm X-T5', '2026-11-22T17:56:12', null, '暮色中的帆船', 'Sailboats at dusk'],
];
export const sample = {
  scanId: 'sample', index: sampleShots.map(([stem, camera, capturedAt, raw, caption, captionEn], position) => {
    const assetId = `sample:${stem}`;
    return {
      assetId, name: `${stem}.JPG`, camera, capturedAt, position, caption, captionEn, hasPreview: true,
      pair: raw ? 'paired' : 'jpeg-only', metadata: { status: 'sample', capturedAt, model: camera },
      files: [{ id: assetId, name: `${stem}.JPG` }, ...(raw ? [{ id: `${assetId}:raw`, name: `${stem}.${raw}` }] : [])],
    };
  }),
  marks: {}, reviews: [],
};
