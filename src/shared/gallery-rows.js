// Only the dimensions are needed to reserve the scroll range. A block holds
// two complete rows, so mounting it never changes where a flex line wraps.
export function galleryRatio(item, demo = false) {
  const { width, height, orientation } = item.metadata ?? {};
  if (!width || !height) return demo ? 1 : 1.5;
  return Math.max(.6, Math.min(2.5, orientation >= 5 && orientation <= 8 ? height / width : width / height));
}

// The manual picker has square cards and a one-line caption. Reserve the
// same space as .ps-picker, including a partially filled final row.
export function pickerBlocks(ids, width) {
  const gap = 15, columns = Math.max(2, Math.floor((width + gap) / (158 + gap)));
  const height = (width + gap) / columns - gap + 29;
  const blocks = [];
  for (let i = 0; i < ids.length; i += columns * 3) {
    const rows = [];
    for (let j = i; j < Math.min(i + columns * 3, ids.length); j += columns) {
      rows.push(ids.slice(j, j + columns));
    }
    blocks.push({ rows, columns, height: rows.length * (height + gap) - gap });
  }
  return blocks;
}

export function galleryBlocks(ids, byId, width) {
  // Match the gallery container breakpoints and card cap in workflow.css.
  const square = width <= 410, compact = width <= 660;
  const gap = compact ? 8 : 10, vertical = compact ? 12 : 17;
  const target = compact ? 130 : Math.max(155, Math.min(230, width * .19));
  const blocks = [];
  let row = [], sum = 0;
  function flush() {
    if (!row.length) return;
    const available = width - gap * (row.length - 1);
    const height = square ? (width - gap) / 2 : Math.min(target * 1.4, available / sum);
    let block = blocks.at(-1);
    if (!block || block.rows.length === 2) {
      block = { rows: [], height: 0 };
      blocks.push(block);
    } else block.height += vertical;
    block.rows.push(row);
    block.height += height + 25; // 7px caption gap + one 18px line
    row = [];
    sum = 0;
  }
  for (const id of ids) {
    const ratio = galleryRatio(byId.get(id));
    if (square ? row.length === 2 : (sum + ratio) * target + row.length * gap > width) flush();
    row.push(id);
    sum += ratio;
  }
  flush();
  return blocks;
}
