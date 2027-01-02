import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

function editPreferences(value) {
  return {
    enabled: value?.enabled === true,
    presets: ['camera', 'natural', 'highlights'].filter(key => Array.isArray(value?.presets) && value.presets.includes(key)),
    note: typeof value?.note === 'string' ? value.note.trim().slice(0, 480) : '',
  };
}

// Per DSH profile. AI notes have their own retention limit so thumbnail churn cannot evict them.
// Directory permissions and scan tokens are never restored from disk.
export async function openLibrary(unit, base = path.join(process.platform === 'darwin'
  ? path.join(homedir(), 'Library', 'Caches') : process.env.LOCALAPPDATA || homedir(), 'DSH-Photograph')) {
  const saved = (await unit.loadAll()).tables?.library?.profile;
  let state = { id: randomUUID(), recent: [], preference: '', cache: true, semanticEnabled: true, ...saved };
  if (!/^[0-9a-f-]{36}$/.test(state.id)) state.id = randomUUID();
  if (!saved) await unit.putRecord('library', 'profile', state);
  let db, read, write, getNote, setNote, noteWrites = 0, bytes = 0, writes = 0;
  let readVector, writeVector, vectorCount = 0;
  const limit = 160 * 1024 * 1024;
  const digest = key => createHash('sha256').update('v1:' + key).digest('hex');
  function close() { db?.close(); db = null; }
  async function connect() {
    try {
      const { DatabaseSync } = await import('node:sqlite');
      await mkdir(base, { recursive: true });
      db = new DatabaseSync(path.join(base, state.id + '.sqlite'));
      // Repeated header reads must not wait for a disk flush per photo.
      db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA journal_size_limit=4194304');
      db.exec('CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, value BLOB NOT NULL, saved INTEGER NOT NULL)');
      db.exec('CREATE TABLE IF NOT EXISTS visual_notes (key TEXT PRIMARY KEY, value TEXT NOT NULL, saved INTEGER NOT NULL)');
      db.exec('CREATE TABLE IF NOT EXISTS photo_embeddings (key TEXT PRIMARY KEY, value BLOB NOT NULL CHECK(length(value)=2048))');
      readVector = db.prepare('SELECT value FROM photo_embeddings WHERE key=?');
      writeVector = db.prepare('INSERT OR REPLACE INTO photo_embeddings VALUES(?,?)');
      vectorCount = db.prepare('SELECT count(*) AS n FROM photo_embeddings').get().n;
      getNote = db.prepare('SELECT value FROM visual_notes WHERE key=?');
      setNote = db.prepare('INSERT OR REPLACE INTO visual_notes VALUES(?,?,?)');
      read = db.prepare('SELECT value FROM cache WHERE key=?');
      write = db.prepare('INSERT OR REPLACE INTO cache VALUES(?,?,?)');
      bytes = Number(db.prepare('SELECT COALESCE(SUM(length(value)),0) AS n FROM cache').get().n);
    } catch { close(); } // Older hosts can still browse with memory caching.
  }
  if (state.cache) await connect();
  function get(key) {
    if (!db || !state.cache) return;
    try {
      const row = read.get(digest(key));
      if (row) return Buffer.from(row.value);
    } catch { close(); }
  }
  function put(key, value) {
    if (!db || !state.cache || value.length > 1024 * 1024) return;
    try {
      write.run(digest(key), value, Date.now());
      bytes += value.length;
      if (bytes > limit || ++writes >= 512) {
        writes = 0;
        db.exec('DELETE FROM cache WHERE rowid IN (SELECT rowid FROM cache ORDER BY saved DESC, rowid DESC LIMIT -1 OFFSET 12000)');
        if (bytes > limit) db.exec('DELETE FROM cache WHERE rowid IN (SELECT rowid FROM (SELECT rowid, SUM(length(value)) OVER (ORDER BY saved DESC, rowid DESC) AS n FROM cache) WHERE n > 150994944)');
        bytes = Number(db.prepare('SELECT COALESCE(SUM(length(value)),0) AS n FROM cache').get().n);
      }
    } catch { close(); }
  }
  function readNote(key) {
    if (!state.cache || !db) return;
    const text = getNote.get(digest(key))?.value;
    if (!text) return;
    try { return JSON.parse(text); } catch { return; }
  }
  function writeNote(key, note) {
    if (!state.cache || !db) throw new Error('无法保存画面分析，请检查缓存设置。');
    setNote.run(digest(key), JSON.stringify(note), Date.now());
    if (++noteWrites >= 100) {
      noteWrites = 0;
      db.exec('DELETE FROM visual_notes WHERE rowid IN (SELECT rowid FROM visual_notes ORDER BY saved DESC, rowid DESC LIMIT -1 OFFSET 20000)');
    }
  }
  function embedding(key) {
    if (!db || !state.cache) return;
    const bytes = readVector.get(digest(key))?.value;
    if (bytes?.byteLength !== 2048) return;
    const vector = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + 2048));
    if (vector.every(Number.isFinite)) return vector;
  }
  function saveEmbeddings(entries) {
    if (!db || !state.cache || !state.semanticEnabled) throw new Error('Local indexing unavailable.');
    db.exec('BEGIN');
    try {
      for (const [key, vector] of entries) writeVector.run(digest(key), Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength));
      // This cache has a separate budget from JPEG thumbnails and visual notes.
      if (vectorCount + entries.length > 50_000) {
        db.exec('DELETE FROM photo_embeddings WHERE rowid IN (SELECT rowid FROM photo_embeddings ORDER BY rowid DESC LIMIT -1 OFFSET 48000)');
        vectorCount = db.prepare('SELECT count(*) AS n FROM photo_embeddings').get().n;
      } else vectorCount += entries.length;
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  const folderKey = folder => folder.path.startsWith('/') ? folder.path : folder.path.toLowerCase();
  function settings() {
    return { recent: state.recent, preference: state.preference, editPreferences: editPreferences(state.editPreferences),
      picturesRoot: process.platform === 'win32' ? 'D:\\Pictures' : path.join(homedir(), 'Pictures'),
      cache: state.cache, available: !!db, semanticEnabled: state.semanticEnabled };
  }
  let tail = Promise.resolve();
  function update(change) {
    const job = tail.then(async () => {
      const next = { ...state };
      if (change.folder) next.recent = [change.folder, ...state.recent.filter(f =>
        folderKey(f) !== folderKey(change.folder))].slice(0, 5);
      if (change.forget === true) next.recent = [];
      if (typeof change.preference === 'string') next.preference = change.preference.trim().slice(0, 600);
      if (change.editPreferences !== undefined) next.editPreferences = editPreferences(change.editPreferences);
      if (typeof change.cache === 'boolean') next.cache = change.cache;
      if (typeof change.semanticEnabled === 'boolean') next.semanticEnabled = change.semanticEnabled;
      if (change.clear || change.clearNotes || change.clearEmbeddings || (db && state.cache && !next.cache)) {
        if (!db) await connect();
        if (!db) throw new Error('缓存不可用，无法清理。');
        if (change.clearNotes || change.clear || !next.cache) db.exec('DELETE FROM visual_notes');
        if (change.clearEmbeddings || change.clear || !next.cache) {
          db.exec('DELETE FROM photo_embeddings');
          vectorCount = 0;
        }
        if (change.clear || !next.cache) {
          db.exec('DELETE FROM cache');
          bytes = 0;
        }
        db.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE)');
      }
      await unit.putRecord('library', 'profile', next);
      state = next;
      if (!state.cache) close();
      else if (!db && change.cache) await connect();
      return settings();
    });
    tail = job.catch(() => {});
    return job;
  }
  return { get, put, readNote, writeNote, settings, update, embedding, saveEmbeddings,
    modelDir: path.join(base, 'cn-clip-' + state.id), vectorCount: () => vectorCount,
    async close() { await tail; close(); } };
}
