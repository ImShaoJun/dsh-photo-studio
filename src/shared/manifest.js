// Use the explicitly confirmed version, even while the user tries another selection.
export function selectionManifest(task, byId, directory, format = 'names') {
  const approved = task.versions.find(v => v.id === task.confirmedId);
  if (!approved || task.stale) throw new Error('请先核对并确认选片。');
  const records = approved.items.map(({ assetId }, i) => {
    const row = byId.get(assetId);
    const files = row.files.filter(file => {
      if (format === 'jpeg') return file.kind === 'jpeg' || /\.jpe?g$/i.test(file.name);
      if (format === 'raw') return file.kind === 'raw' || (!file.kind && !/\.jpe?g$/i.test(file.name));
      return true;
    });
    return [String(i + 1), files.map(file => file.name).join('\t'), row.capturedAt || '', row.camera || ''];
  }).filter(record => record[1]);
  // Quoting alone does not stop spreadsheet formulas in camera metadata or filenames.
  function cell(value) {
    const s = String(value);
    return '"' + (/^\s*[=+\-@]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"';
  }
  const csv = [['Order', 'Files', 'Capture time', 'Camera'], ...records]
    .map(fields => fields.map(cell).join(',')).join('\r\n');
  const names = records.map(record => record[1]);
  const separator = directory?.startsWith('/') ? '/' : '\\';
  const paths = directory && names.flatMap(row => row.split('\t').map(name => directory + separator + name));
  return { names: names.join('\n'), paths: paths?.join('\n'), csv, count: names.length };
}
