// A saved look always wins. Without one, prefer the camera JPEG, only
// developing RAW when requested or when no JPEG is available.
export function outputSource(row, entry, demo = false, requested) {
  const raw = !demo && row.files.some(f => f.kind === 'raw');
  const embedded = !demo && row.previewSource === 'rw2-embedded';
  const saved = !!entry?.saved;
  const choices = [];
  if (row.hasPreview) choices.push('quick');
  if (raw) {
    if (embedded) choices.push('art-camera');
    choices.push('art');
  }
  const engine = saved ? entry.savedEngine ?? 'quick' : requested ?? choices[0];
  const source = engine === 'quick' ? embedded ? 'embedded' : 'jpeg' :
    engine === 'art-camera' ? 'camera' : raw ? 'raw' : 'developed';
  return { saved, engine, source, choices: saved ? [] : choices,
    valid: saved ? engine === 'quick' ? !!row.hasPreview :
      engine === 'art-camera' ? raw : engine === 'art' && (raw || row.hasPreview) :
      choices.includes(engine) };
}

export function outputFilename(name, position) {
  const stem = name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim();
  return String(position + 1).padStart(2, '0') + '-' + (Array.from(stem).slice(0, 60).join('') || 'photo') + '.jpg';
}
