// Partition only the current filtered rows. No original is dropped, even if it has no preview.
export function groupShoot(rows, features, marks, mode) {
  const groups = [];
  const distance = (a, b) => {
    const x = features.get(a)?.values, y = features.get(b)?.values;
    if (!x || !y) return Infinity;
    let sum = 0;
    for (let i = 0; i < x.length; i++) sum += Math.abs(x[i] - y[i]);
    return sum / x.length;
  };
  const rank = id => ({ keep: 4000, candidate: 2000, reject: -4000 }[marks[id]] || 0) +
    (features.get(id)?.score ?? -1000);
  let prev;
  for (const row of rows) {
    const id = row.assetId;
    if (row.pair === 'related') continue;
    const time = Date.parse(row.capturedAt);
    const gap = Math.abs(time - Date.parse(prev?.capturedAt)) / 1000;
    let group;
    const last = groups.at(-1);
    if (last && mode === 'event' && gap <= 2700 && prev.capturedAt.slice(0, 10) === row.capturedAt.slice(0, 10)) {
      const change = distance(id, prev.assetId);
      if (gap <= 900 || !Number.isFinite(change) || change < 40) group = last;
    } else if (last && mode === 'burst' && gap <= 2 && row.camera && row.camera === prev.camera) {
      group = last;
    } else if (mode === 'similar' && features.get(id)) {
      let best = 19;
      for (const candidate of groups.slice(-12)) {
        const span = Math.abs(time - candidate.time);
        if (span > 1800000 || Number.isNaN(span) && (row.capturedAt || candidate.start)) continue;
        const d = distance(id, candidate.assetIds[0]);
        if (d < best) { best = d; group = candidate; }
      }
    }
    if (!group) {
      group = { key: mode + '-' + id, start: row.capturedAt, time, count: 0, assetIds: [], representative: id };
      groups.push(group);
    }
    group.assetIds.push(id);
    group.count++;
    group.end = row.capturedAt;
    if (rank(id) > rank(group.representative)) group.representative = id;
    prev = row;
  }
  const sets = groups.filter(g => g.count > 1);
  const totalGroups = sets.length;
  sets.forEach((group, index) => { group.number = index + 1; });
  const singles = groups.filter(g => g.count === 1).map(g => g.representative);
  const representatives = groups.map(g => g.representative).filter(id => marks[id] !== 'reject');
  singles.push(...rows.filter(row => row.pair === 'related').map(row => row.assetId));
  if (singles.length) sets.push({ key: 'single', count: singles.length, assetIds: singles });
  return { groups: sets, representatives, totalGroups };
}
