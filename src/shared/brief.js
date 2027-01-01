// Only narrow on explicit calendar expressions. Unknown or ambiguous dates must
// never silently turn an empty match into a request for the entire album.
export function briefDates(text, year = new Date().getFullYear()) {
  const match = text.match(/(?:(20\d{2})年|(今年|去年))\s*([零一二三四五六七八九十\d]{1,2})(?:月?\s*(?:至|到|[-—~])\s*([一二三四五六七八九十\d]{1,2}))?月/);
  if (!match || /(?:除外|以外|之前|之后|以前|以后)/.test(text) ||
      /(?:除去?|除了|不要|不含|排除)\s*$/.test(text.slice(0, match.index)) ||
      /(?:今年|去年|20\d{2}年|[一二三四五六七八九十\d]月)/.test(text.replace(match[0], ''))) return null;
  const [, explicit, relative, month, to] = match;
  const y = explicit ? Number(explicit) : year - Number(relative === '去年');
  const number = v => Number(v) || ' 一二三四五六七八九十'.indexOf(v);
  const pair = !to && /^[一二三四五六七八][二三四五六七八九]$/.test(month) && number(month[1]) === number(month[0]) + 1;
  const parse = v => v === '十一' ? 11 : v === '十二' ? 12 : number(v);
  const start = parse(pair ? month[0] : month);
  const end = parse(pair ? month[1] : to || month);
  if (!(start >= 1 && end >= start && end <= 12)) return null;
  const key = n => y + '-' + String(n).padStart(2, '0');
  return { start: key(start), end: key(end) };
}

export function briefScope(index, scope, dates, rawOnly) {
  const ids = scope && new Set(scope);
  return index.filter(row => {
    if (row.pair === 'related' || (ids && !ids.has(row.assetId))) return false;
    if (rawOnly && !['raw-only', 'paired'].includes(row.pair) && !row.files.some(f => f.kind === 'raw')) return false;
    const month = row.capturedAt?.slice(0, 7);
    return !dates || (month && month >= dates.start && month <= dates.end);
  });
}
