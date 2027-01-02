import { createHash, randomUUID } from 'node:crypto';
import { PHOTO_CONTROLS, photoSettings, usesArt } from '../shared/adjustments.js';
import { outputSource } from '../shared/delivery.js';
import { PLAN_METHODS, editPlan } from './edit-plan.js';
import { sample } from '../shared/sample.js';
import { reviewSignature } from './reviews.js';
import { MAX_SELECTION, replacementRange, editableSlots, hasRaw, isPhoto, matchesLocks, taskActivity, taskVersion } from '../shared/tasks.js';

export const TASK_METHODS = new Set([
  ...PLAN_METHODS, 'askPhoto', 'savePhotoEdit', 'photoEditImage', 'photoEditSource',
  'openSinglePhoto', 'savedThumbnail', 'exportPick', 'refreshArt', 'syncPhotoEdits', 'undoPhotoSync',
  'listTasks', 'createTask', 'setTaskLocks', 'setTaskLike', 'saveTaskSelection', 'suggestTask', 'selectTaskVersion', 'confirmTask',
]);
const sampleAlbum = { ...sample, key: 'sample', byAsset: new Map(sample.index.map(row => [row.assetId, row])) };
const now = () => new Date().toISOString();

// One checkpoint at a handoff, never a write per slider tick. A checkpoint
// belongs to this photo in this task and does not change the chosen save.
function rememberTone(entry, engine, settings, before, createdAt) {
  const same = note => (note.engine ?? 'quick') === engine && note.adjustments &&
    JSON.stringify(note.adjustments) === JSON.stringify(settings) &&
    JSON.stringify(note.before) === JSON.stringify(before);
  if (entry.messages?.some(same) || entry.manual?.some(same)) return entry;
  const note = { id: randomUUID(), createdAt, engine, before, adjustments: settings };
  return { ...entry, manual: [...(entry.manual ?? []), note] };
}

// Task sources are snapshots of a set of files, not a live filename search.
function signature(album, ids) {
  if (album === sampleAlbum) return 'coast-1';
  const hash = createHash('sha256');
  for (const id of ids) {
    const row = album.byAsset.get(id);
    if (!row) return null;
    for (const file of row.files) hash.update(file.id).update(album.stats.get(file.id)).update('\0');
  }
  return hash.digest('hex');
}

function newTask(album, name, goal, rawOnly, count, assetIds) {
  return {
    id: randomUUID(), albumKey: album.key, signature: signature(album, assetIds),
    name, goal, rawOnly, count, assetIds, revision: 1, createdAt: now(),
    currentId: null, confirmedId: null, lockedIds: [], likedIds: [], versions: [],
  };
}

// Only the example collection gets prepared selections. Creating a real task never calls a model.
function examples() {
  const preset = (id, name, goal, picks, summary, rawOnly, confirmed) => {
    const source = sample.index.filter(row => !rawOnly || hasRaw(row)).map(row => row.assetId);
    const task = newTask(sampleAlbum, name, goal, rawOnly, picks.length, source);
    const items = picks.map(i => ({ assetId: sample.index[i].assetId, name: sample.index[i].name, reason: '' }));
    const v = { id: id + '-first', number: 1, parentId: null, items, source: 'example', request: '', summary };
    return { ...task, id, createdAt: '', versions: [v], currentId: v.id, confirmedId: confirmed ? v.id : null };
  };
  return [
    preset('sample-share', '选两张照片发朋友圈', '想用清晨和傍晚的景色，记录这趟海边旅行。', [2, 3],
      '清晨的海面是冷蓝色，傍晚的渔港是暖橙色。塔顶的一点光和岸边的灯火正好呼应。', false, true),
    preset('sample-raw', '挑三张照片做精修', '只选有 RAW 原片、明暗层次丰富的照片。', [0, 2, 4],
      '松树下的岩石可以提亮，灯塔后的远山可以试着去雾，木屋的窗光可以调暗一些。', true, false),
    preset('sample-print', '选两张照片做海报', '用冷色调的海景做一组海报，一张远景，一张近景。', [0, 1],
      '松树和海岸交代了拍摄地点，浪花的特写让人感受到风和水汽。', false, true),
  ];
}

export function createTaskActions({ store, runReview, scope, transact, fail, safeDirectory, checkedStat, preview, selectPhotos, advisePhoto, editImage, cameraSource, modelKey, artStatus }) {
  // All access to this map runs on the same write chain as marks and reviews.
  // Never mutate a published record. Failed writes must not change displayed decisions.
  let records;
  // Unsaved direct edits are scoped to the active scan, never listed or
  // published until a successful save or a conversation worth resuming.
  const drafts = new WeakMap();
  const running = new Set();
  const invalid = message => fail('INVALID_TASK', message);
  function value(task, album) {
    const { albumKey, signature: saved, batchUndo, ...publicTask } = task;
    // The restore points never travel to the client or a model.
    if (batchUndo && batchUndo.versionId === task.currentId) {
      publicTask.lastSync = { id: batchUndo.id, source: batchUndo.source, ids: batchUndo.changes.map(change => change.id) };
    }
    return { ...publicTask, stale: saved !== signature(album, task.assetIds) };
  }
  function guard(album, signal) {
    signal.throwIfAborted();
    if (album !== sampleAlbum) scope({ scanId: album.scanId });
  }
  async function ensureLoaded() {
    if (records) return;
    const saved = (await store.loadAll()).tables.tasks ?? {};
    records = new Map(examples().map(task => [task.id, task]));
    for (const [key, task] of Object.entries(saved)) {
      if (task?.id === key && Array.isArray(task.versions) && Array.isArray(task.assetIds)) records.set(key, task);
    }
  }
  async function publish(album, task, signal, action = 'selection') {
    guard(album, signal);
    if (album !== sampleAlbum) task = { ...task, updatedAt: now(), lastAction: action };
    await store.putRecord('tasks', task.id, task);
    records.set(task.id, task);
    if (drafts.get(album)?.id === task.id) drafts.delete(album);
    return { task: value(task, album) };
  }
  function text(input, max, optional = false) {
    if (typeof input !== 'string' || input.length > max || (!optional && !input.trim())) invalid('请填写有效的任务名称或选片要求。');
    return input.trim();
  }
  function unique(ids, allowed) {
    const available = new Set(allowed);
    if (!Array.isArray(ids) || ids.length > allowed.length || new Set(ids).size !== ids.length ||
        ids.some(id => !available.has(id))) invalid('照片重复或不在当前选择范围内。');
    return [...ids];
  }
  function current(album, args, signal) {
    guard(album, signal);
    const draft = drafts.get(album);
    const task = records.get(args.taskId) ?? (draft && draft.id === args.taskId ? draft : null);
    if (!task || task.albumKey !== album.key) fail('UNKNOWN_TASK', '此目录中找不到该任务。');
    if (task.direct && !['photoEditImage','photoEditSource','askPhoto','savePhotoEdit','savedThumbnail'].includes(args.method) &&
        !PLAN_METHODS.has(args.method)) invalid('独立修图不参与选片。');
    if (args.method !== 'photoEditImage' && task.revision !== args.revision) fail('TASK_CONFLICT', '任务已更新，请查看最新版本后重试。');
    if (value(task, album).stale) fail('STALE_TASK', '这批照片发生了变化，原记录保留为只读。请新建任务。');
    return task;
  }
  async function checkFiles(album, ids, signal) {
    if (album === sampleAlbum) return;
    await safeDirectory(album.path, signal);
    for (const id of ids) {
      guard(album, signal);
      for (const file of album.byAsset.get(id).files) await checkedStat(album, album.byFile.get(file.id));
    }
    await safeDirectory(album.path, signal);
  }
  function append(album, task, items, details) {
    const ids = unique(items.map(item => item.assetId), task.assetIds);
    if (ids.length !== task.count || !matchesLocks(task, items)) invalid('选片数量不对，或改动了已锁定的照片。');
    const previous = taskVersion(task);
    if (previous && ids.length === previous.items.length && ids.every((id, i) => previous.items[i].assetId === id)) {
      fail('UNCHANGED_SELECTION', '选出的照片与当前版本相同。试试指定要更换的照片或换个要求。');
    }
    const version = {
      id: randomUUID(), number: task.versions.length + 1, parentId: task.currentId,
      ...details, createdAt: now(), lockedIds: task.lockedIds,
      items: items.map(({ assetId, reason }) => ({
        assetId, name: album.byAsset.get(assetId).name, reason: text(reason, 500, true),
      })),
    };
    return { ...task, versions: [...task.versions, version], currentId: version.id };
  }
  function getAlbumTasks(album) {
    return [...records.values()].filter(task => task.albumKey === album.key);
  }
  async function openSingle(album, id, signal) {
    const row = album.byAsset.get(id);
    if (!row || !isPhoto(row)) invalid('请从当前图库选择一张照片。');
    await checkFiles(album, [id], signal);
    const camera = !!artStatus().artVersion && album !== sampleAlbum && !!(await cameraSource(album, row, signal));
    guard(album, signal);
    const saved = getAlbumTasks(album).find(t => t.direct && t.assetIds[0] === id && !value(t, album).stale);
    if (saved) return { task: value(saved, album), camera };
    const base = newTask(album, row.name, '', false, 1, [id]);
    const task = append(album, { ...base, direct: true, withImages: false },
      [{ assetId: id, reason: '' }], { source: 'user', request: '', summary: '' });
    drafts.set(album, task);
    return { task: value(task, album), camera, temporary: true };
  }
  // Called only with a host-generated report or a previously stored review. Never accept
  // model picks, filenames, or an expanded source range from the task creation RPC.
  async function firstVersion(album, assetIds, picks, { title, goal, reviewId, rawOnly = false, ...details }, signal) {
    if (!picks.length || picks.length > MAX_SELECTION || picks.some(item => typeof item.reason !== 'string' || !item.reason.trim())) {
      invalid('没有可用的选片建议，或照片数量超出范围。');
    }
    await checkFiles(album, assetIds, signal);
    return transact(async () => {
      await ensureLoaded();
      guard(album, signal);
      const existing = getAlbumTasks(album);
      if (reviewId) {
        const found = existing.find(task => task.reviewId === reviewId);
        if (found) {
          const task = value(found, album);
          if (task.stale) fail('STALE_TASK', '原片已变化，旧任务仅供查阅。');
          return { task };
        }
      }
      const names = new Set(existing.map(task => task.name));
      const base = Array.from((title || goal).replace(/\s+/g, ' ').trim()).slice(0, 32).join('') || 'AI 选片';
      let name = base;
      for (let n = 2; names.has(name); n++) name = base + ' · ' + n;
      const task = newTask(album, name, goal.slice(0, 1000), rawOnly && assetIds.every(id => hasRaw(album.byAsset.get(id))), picks.length, assetIds);
      task.withImages = details.withImages;
      if (reviewId) task.reviewId = reviewId;
      const first = append(album, task, picks, { ...details, source: 'ai', slot: null });
      return publish(album, first, signal);
    });
  }
  async function fromAnalysis(selected, rows, report, request, withImages, signal) {
    const album = selected === sample ? sampleAlbum : selected;
    const offered = rows.map(row => row.assetId);
    unique(report.items.map(item => item?.assetId), offered);
    const picks = report.items.filter(item => item.suggestedMark !== 'reject' && isPhoto(album.byAsset.get(item.assetId)));
    if (!picks.length) return null;
    return firstVersion(album, rows.filter(isPhoto).map(row => row.assetId), picks, {
      rawOnly: report.rawOnly === true,
      title: typeof report.title === 'string' ? report.title.trim() : '', goal: request, request, summary: report.summary.trim().slice(0, 4000),
      coverage: report.review, ...(report.reused != null && { reused: report.reused }), model: report.model, inspected: report.inspected, usedPreference: !!report.usedPreference, shortlist: report.shortlist, withImages: withImages ?? report.inspected > 0,
    }, signal);
  }
  async function fromReview(selected, review, signal) {
    const album = selected === sample ? sampleAlbum : selected;
    if (!review || review.source !== 'agent') fail('UNKNOWN_REVIEW', '找不到可转为任务的 AI 建议。');
    const picks = review.items.filter(item => {
      if (item.suggestedMark === 'reject') return false;
      const row = album.byAsset.get(item.assetId);
      if (!row || (album !== sampleAlbum && item.signature !== reviewSignature(album, row))) {
        fail('STALE_REVIEW', '建议中的原片已发生变化，请重新选片。');
      }
      return isPhoto(row);
    });
    // Legacy reviews have no record of their original query or sharing preference.
    const goal = '从这组 AI 建议的 ' + picks.length + ' 张照片中继续选片';
    return firstVersion(album, picks.map(item => item.assetId), picks, {
      reviewId: review.id, title: 'AI 建议选片', goal, request: '', summary: '已保留原建议中的照片和理由。', withImages: false,
    }, signal);
  }
  function resize(task, count = task.count) {
    const max = Math.min(MAX_SELECTION, task.assetIds.length);
    if (!Number.isInteger(count) || count < 1 || count > max) invalid('这个任务可以选 1 至 ' + max + ' 张照片。');
    if (taskVersion(task)?.items.slice(count).some(item => task.lockedIds.includes(item.assetId))) {
      invalid('减少数量会移除已锁定的位置，请先解锁。');
    }
    return { ...task, count };
  }
  async function create(album, args, signal) {
    const name = text(args.name, 80), goal = text(args.goal ?? '', 1000, true);
    const rawOnly = args.rawOnly === true;
    const offered = album.index.filter(isPhoto).map(row => row.assetId);
    const ids = unique(args.assetIds ?? offered, offered).filter(id => !rawOnly || hasRaw(album.byAsset.get(id)));
    const limit = Math.min(MAX_SELECTION, ids.length);
    if (!limit || !Number.isInteger(args.count) || args.count < 1 || args.count > limit) invalid('请按可用照片数选择 1 至 20 张。');
    if (getAlbumTasks(album).some(task => task.name === name && !value(task, album).stale)) invalid('已有同名任务，请换个名字。');
    const task = newTask(album, name, goal, rawOnly, args.count, ids);
    if (typeof args.withImages === 'boolean') task.withImages = args.withImages;
    if (args.useSelection === true) {
      // Keep the full task pool for later replacements. Only the ordered picks
      // become version one, and publish nothing if any of them is invalid.
      const chosen = args.initialPicks === undefined ? ids : unique(args.initialPicks, ids);
      if (chosen.length !== args.count || args.assetIds?.length !== ids.length) invalid('请重新核对选中的照片。');
      await checkFiles(album, chosen, signal);
      const picks = chosen.map(assetId => ({ assetId, reason: '' }));
      return publish(album, append(album, task, picks, { source: 'user', request: '', summary: '' }), signal);
    }
    return publish(album, task, signal);
  }
  async function change(album, args, signal) {
    const task = current(album, args, signal);
    const active = taskVersion(task);
    let next;
    if (args.method === 'setTaskLike') {
      const liked = new Set(task.likedIds ?? []);
      if (typeof args.liked !== 'boolean' || !active?.items.some(item => item.assetId === args.assetId)) invalid('请选择当前版本内的照片。');
      if (args.liked) liked.add(args.assetId);
      else liked.delete(args.assetId);
      next = { ...task, likedIds: [...liked] };
    } else if (args.method === 'setTaskLocks') {
      const ids = unique(args.lockedIds, active?.items.map(item => item.assetId) ?? []);
      next = { ...task, lockedIds: ids };
    } else if (args.method === 'saveTaskSelection') {
      const ids = unique(args.assetIds, task.assetIds);
      const reasons = new Map(active?.items.map(item => [item.assetId, item.reason]));
      next = append(album, resize(task, args.count), ids.map(assetId => ({ assetId, reason: reasons.get(assetId) || '' })), {
        source: 'user', request: text(args.request ?? '', 4000, true), summary: '',
      });
      await checkFiles(album, ids, signal);
    } else {
      const version = taskVersion(task, args.versionId);
      if (!args.versionId || !version) invalid('找不到要查看的版本。');
      if (args.method === 'selectTaskVersion') {
        if (!matchesLocks(task, version.items)) invalid('这个版本会改变已锁定的照片，请先解锁。');
        next = { ...task, currentId: version.id, count: version.items.length };
      } else {
        if (args.method !== 'confirmTask' || version !== active) invalid('只能确认当前查看的版本。');
        if (version.id === task.confirmedId) return { task: value(task, album) };
        await checkFiles(album, version.items.map(item => item.assetId), signal);
        next = { ...task, confirmedId: version.id, versions: task.versions.map(v => v === version ? { ...v, confirmedAt: now() } : v) };
      }
    }
    return publish(album, { ...next, revision: task.revision + 1 }, signal);
  }
  async function suggest(album, args, signal) {
    const request = text(args.request, 4000);
    const task = await transact(async () => { await ensureLoaded(); return current(album, args, signal); });
    if (running.has(task.id)) fail('BUSY', '此任务正在选片，稍后再试。');
    const active = taskVersion(task);
    if (args.slot != null && (!active || !Number.isInteger(args.slot))) invalid('请指定要替换的照片。');
    const discussing = args.discuss === true;
    const previous = active?.parentId && taskVersion(task, active.parentId);
    const prior = previous?.items?.[args.previousSlot];
    if (args.previousSlot != null && (!discussing || !Number.isInteger(args.previousSlot) || !prior ||
        !active.items[args.previousSlot] || active.items.some(item => item.assetId === prior.assetId) ||
        !task.assetIds.includes(prior.assetId))) invalid('请重新选择要对照的上一版照片。');
    const fromCurrent = discussing || args.fromCurrent === true;
    if (fromCurrent && !active) invalid('请先选出一版照片。');
    // Explicit user pins made with a prompt commit only together with a valid new version.
    const pins = unique(args.pinIds ?? [], active?.items.map(item => item.assetId) ?? []);
    const candidate = discussing ? task : resize({ ...task, lockedIds: [...new Set([...task.lockedIds, ...pins])] }, args.count);
    if (fromCurrent && (candidate.count > active.items.length || (!discussing && args.slot != null))) invalid('换片或增加照片时，请从任务范围中选。');
    if (args.slot != null && candidate.count !== task.count) invalid('只替换一张时不能同时改变选片数量。');
    const slots = editableSlots(candidate, args.slot).filter(i => !args.addOnly || !active || i >= active.items.length);
    if (!discussing && !slots.length) invalid('请先解锁需要更换的照片。');
    if (!discussing && args.slot != null && task.count === task.assetIds.length) invalid('没有其他照片可替换。');
    running.add(task.id);
    try {
      const localSearch = !fromCurrent && args.withImages === true && args.reviewMode !== 'full' &&
        album !== sampleAlbum && args.localSearch?.enabled === true ? args.localSearch : undefined;
      const quickSwap = !fromCurrent && args.slot != null && !args.fullRange && args.reviewMode !== 'full';
      const nearby = quickSwap && replacementRange(task, args.slot, album.byAsset);
      const fallbackIds = quickSwap && localSearch && nearby.length < task.assetIds.length ? nearby : undefined;
      const ids = fromCurrent ? active.items.map(item => item.assetId)
        : quickSwap && !fallbackIds ? nearby : task.assetIds;
      if (args.previousSlot != null) ids.push(prior.assetId);
      const allowed = new Set(ids);
      const rows = ids.map(id => album.byAsset.get(id));
      const withImages = args.withImages === true;
      guard(album, signal);
      const report = await runReview(album, args.visualPlan, {
        reviewMode: args.reviewMode, localSearch, fallbackIds,
        preference: typeof args.preference === 'string' ? args.preference.trim().slice(0, 600) : '',
        task: candidate, rows, request, slot: args.slot, previousSlot: args.previousSlot, editable: slots, discussing, withImages, signal, demo: album === sampleAlbum,
        sampled: !!album.snapshot?.truncated,
        onProgress: progress => album.progress?.set(task.id, progress),
        readPreview: assetId => {
          if (!allowed.has(assetId)) invalid('照片超出了任务范围。');
          return preview({ scanId: album.scanId, assetId, size: 'thumbnail' }, 'agent', signal);
        },
      }, selectPhotos);
      guard(album, signal);
      const details = {
        source: 'ai', request, summary: text(report?.summary, 4000), model: report.model,
        coverage: report.review, shortlist: report.shortlist, rangeCount: report.review?.total ?? rows.length, usedPreference: !!args.preference,
        ...(report.reused != null && { reused: report.reused }), inspected: report.inspected, slot: args.slot ?? null, withImages, fromCurrent,
      };
      let next;
      if (discussing) {
        const note = { ...details, id: randomUUID(), createdAt: now() };
        next = { ...task, versions: task.versions.map(v => v === active
          ? { ...v, discussion: [...(v.discussion ?? []), note] } : v) };
      } else {
        if (!Array.isArray(report.items) || report.items.length !== candidate.count ||
            report.items.some((item, i) => !item || !allowed.has(item.assetId) || (slots.includes(i)
              ? typeof item.reason !== 'string' || !item.reason.trim()
              : active.items[i].assetId !== item.assetId))) invalid('模型没有按要求选片，未保存这次结果。');
        const items = report.items.map((item, i) => slots.includes(i) ? item : active.items[i]);
        next = append(album, candidate, items, details);
      }
      // A manual replacement or a switch to an earlier version must not re-enable attachments.
      next.withImages = withImages;
      await checkFiles(album, taskVersion(next).items.map(item => item.assetId), signal);
      // No network/model work on the serialization chain. A late response cannot overwrite a newer edit.
      return await transact(() => {
        current(album, args, signal);
        return publish(album, { ...next, revision: task.revision + 1 }, signal);
      });
    } finally {
      album.progress?.delete(task.id);
      running.delete(task.id);
    }
  }
  function targetPhoto(album, task, args) {
    const version = taskVersion(task);
    const slot = version?.items.findIndex(item => item.assetId === args.assetId);
    if (!version || version.id !== args.versionId || slot < 0) invalid('请从当前版本选择要处理的照片。');
    return { row: album.byAsset.get(args.assetId), slot, version };
  }
  function saveEntry(album, task, id, entry, signal) {
    const photoEdits = { ...task.photoEdits, [id]: { ...entry, updatedAt: now() } };
    const next = { ...task, photoEdits, revision: task.revision + 1 };
    // A later explicit save on a target must never be undone by an earlier batch.
    if (next.batchUndo?.changes.some(change => change.id === id) && entry.saved !== task.photoEdits?.[id]?.saved) {
      delete next.batchUndo;
    }
    return publish(album, next, signal, 'edit');
  }

  const restoreFields = ['saved', 'savedBefore', 'savedAt', 'savedEngine', 'updatedAt'];
  async function synchronize(album, task, args, signal) {
    const { version, row: origin } = targetPhoto(album, task, args);
    const ids = unique(args.targetIds, version.items.map(item => item.assetId).filter(id => id !== origin.assetId));
    const fields = unique(args.fields, PHOTO_CONTROLS.map(([key]) => key));
    if (!ids.length || !fields.length || ids.length >= MAX_SELECTION) invalid('请选择要同步的照片和参数。');
    const tone = photoSettings(args.settings);
    if (fields.some(key => !Number.isFinite(args.settings?.[key]) || tone[key] !== args.settings[key])) {
      invalid('无效的调整参数。');
    }
    const art = !!artStatus().artVersion;
    if (!origin.hasPreview && !(art && hasRaw(origin))) invalid('当前照片没有可用的预览。');
    const photoEdits = { ...task.photoEdits };
    const changes = [], time = now();
    await checkFiles(album, [origin.assetId, ...ids], signal);
    for (const id of ids) {
      const row = album.byAsset.get(id);
      const entry = photoEdits[id] ?? {};
      if (entry.saved && args.overwrite !== true) invalid('已修照片需要明确勾选后才能覆盖。');
      // Copy values, never another camera's rendering profile, pixels or conversation.
      const camera = art && album !== sampleAlbum && hasRaw(row) && (!entry.saved || entry.savedEngine === 'art-camera')
        ? await cameraSource(album, row, signal) : null;
      const engine = entry.saved ? entry.savedEngine ?? 'quick' : camera ? 'art-camera' : art ? 'art' : 'quick';
      if ((engine === 'quick' && !row.hasPreview) || (usesArt(engine) && (!art || (!row.hasPreview && !hasRaw(row)))) ||
          (engine === 'art-camera' && !camera)) invalid('选中的照片缺少可用的显影方式，本次未同步。');
      const before = photoSettings(entry.saved);
      const values = { ...before };
      for (const key of fields) values[key] = tone[key];
      if (fields.every(key => before[key] === values[key])) continue;
      const updated = rememberTone(entry, engine, values, before, time);
      const prior = Object.fromEntries(restoreFields.filter(key => Object.hasOwn(entry, key)).map(key => [key, entry[key]]));
      changes.push({ id, prior, hadManual: !!entry.manual, noteId: updated !== entry ? updated.manual.at(-1).id : null });
      photoEdits[id] = { ...updated, saved: values, savedBefore: before, savedAt: time, savedEngine: engine, updatedAt: time };
    }
    if (!changes.length) invalid('这些照片的所选参数已经相同，无需同步。');
    await checkFiles(album, [origin.assetId, ...ids], signal);
    const batchUndo = { id: randomUUID(), source: origin.assetId, changes, versionId: version.id, time };
    return publish(album, { ...task, photoEdits, batchUndo, revision: task.revision + 1 }, signal, 'edit');
  }

  async function undoSync(album, task, args, signal) {
    const { batchUndo, ...next } = task;
    if (!batchUndo || args.syncId !== batchUndo.id || args.versionId !== task.currentId ||
        batchUndo.versionId !== task.currentId) invalid('这次同步已失效，请查看当前任务。');
    await checkFiles(album, batchUndo.changes.map(change => change.id), signal);
    const photoEdits = { ...task.photoEdits };
    for (const { id, prior, noteId, hadManual } of batchUndo.changes) {
      const entry = { ...photoEdits[id] };
      if (entry.savedAt !== batchUndo.time) invalid('照片已另行保存，无法撤销本次同步。');
      for (const key of restoreFields) {
        if (key === 'updatedAt' && entry.updatedAt !== batchUndo.time) continue;
        if (Object.hasOwn(prior, key)) entry[key] = prior[key];
        else delete entry[key];
      }
      if (noteId) {
        entry.manual = entry.manual.filter(note => note.id !== noteId);
        if (!hadManual && !entry.manual.length) delete entry.manual;
      }
      if (Object.keys(entry).length) photoEdits[id] = entry;
      else delete photoEdits[id];
    }
    if (Object.keys(photoEdits).length) next.photoEdits = photoEdits;
    else delete next.photoEdits;
    return publish(album, { ...next, revision: task.revision + 1 }, signal, 'edit');
  }
  async function singlePhoto(album, args, signal) {
    const task = await transact(async () => { await ensureLoaded(); return current(album, args, signal); });
    const { row, slot, version } = targetPhoto(album, task, args);
    const id = row.assetId;
    let entry = task.photoEdits?.[id] ?? {};
    const check = () => checkFiles(album, [id], signal);
    const settings = photoSettings(args.settings);
    const art = usesArt(args.engine);
    const engine = art ? args.engine : 'quick';
    const cameraMatch = engine === 'art-camera';
    if (art && !artStatus().artVersion) fail('ART_UNAVAILABLE', '未检测到 ART，请先安装并重新检测。');
    const editable = row.hasPreview || (art && row.files.some(file => file.kind === 'raw'));
    await check();
    guard(album, signal);
    const reference = args.method === 'photoEditImage' && args.cameraReference === true;
    const source = cameraMatch || reference || args.method === 'photoEditSource' ? await cameraSource(album, row, signal) : null;
    if (args.method === 'photoEditSource') return { camera: !!source };
    if ((cameraMatch || reference) && !source) invalid('这张照片没有可用的 RW2 机内预览。');
    if (reference && (art || args.exportCopy)) invalid('机内参照只用于对比。');
    const render = (tone, options) => editImage(album, row, tone, signal,
      reference ? { reference: source } : art ? { ...options, cameraMatch, source } : null);
    if (args.method === 'photoEditImage') {
      if (!editable) invalid('这张照片没有可用的 JPEG 预览。');
      const exportCopy = args.exportCopy === true;
      const result = await render(art || exportCopy ? settings : null, { exportCopy });
      guard(album, signal);
      await check();
      return result;
    }
    if (editable && (args.method === 'askPhoto' || args.method === 'planPhoto') && args.before) {
      const before = photoSettings(args.before);
      if (JSON.stringify(before) !== JSON.stringify(settings)) {
        // Published atomically with a successful reply. The model still gets
        // only current settings and the existing bounded conversation.
        entry = rememberTone(entry, engine, settings, before, now());
      }
    }
    if (PLAN_METHODS.has(args.method)) {
      if (!art || !editable) invalid('请用 ART 打开一张可编辑的照片。');
      if (running.has(task.id)) fail('BUSY', '请等待当前任务完成。');
      const goal = args.method === 'planPhoto' ? text(args.request, 4000) : entry.plan?.request;
      running.add(task.id);
      try {
        const result = await editPlan({ entry, args, versionId: version.id, settings, request: goal, modelKey, signal,
          render: tone => render(tone, { exportCopy: false }),
          decide: ({ phase, evidence, guard: checkModel }) => advisePhoto({
            phase, evidence, engine, rows: [row], position: slot + 1, settings, signal,
            request: goal, history: phase === 'plan' ? entry.messages?.slice(-4) ?? [] : [],
            preference: typeof args.preference === 'string' ? args.preference.trim().slice(0, 600) : '',
            withImages: true, rendered: true,
            guard: () => { checkModel(); current(album, args, signal); },
            readPreview: async assetId => {
              if (assetId !== id) invalid('只能查看当前照片。');
              const preview = await render(settings, { thumbnail: true, exportCopy: false });
              await check();
              return preview;
            },
          }),
        });
        await check();
        return await transact(() => {
          current(album, args, signal);
          return saveEntry(album, task, id, result, signal);
        });
      } finally { running.delete(task.id); }
    }
    if (args.method === 'savePhotoEdit') {
      if (!editable || !args.settings || typeof args.settings !== 'object' || Array.isArray(args.settings)) invalid('没有可保存的调整。');
      return transact(() => {
        current(album, args, signal);
        const savedAt = now();
        const before = photoSettings(args.before ?? entry.saved);
        const saved = { ...rememberTone(entry, engine, settings, before, savedAt),
          saved: settings, savedAt, savedEngine: engine, savedBefore: before };
        return saveEntry(album, task, id, saved, signal);
      });
    }
    const request = text(args.request, 4000);
    const strength = args.strength === 'strong' ? 'strong' : 'natural';
    if (running.has(task.id)) fail('BUSY', '请等待当前任务完成。');
    running.add(task.id);
    try {
      // A user-requested look at the edited result must never populate the original's visual notes.
      const rendered = art && editable && args.reviewRender === true && args.withImages === true;
      if (rendered && args.visualPlan) invalid('请重新确认本次发送的缩略图。');
      const withImages = args.withImages === true && (row.hasPreview || rendered);
      const report = await runReview(album, args.visualPlan, {
        request, rows: [row], withImages, signal, demo: album === sampleAlbum, rendered, engine, strength, reviewMode: 'quick',
        position: slot + 1, settings, history: entry.messages?.slice(-4) ?? [],
        preference: typeof args.preference === 'string' ? args.preference.trim().slice(0, 600) : '',
        readPreview: assetId => {
          if (!withImages || assetId !== id) invalid('只能查看指定的照片。');
          if (rendered) return render(settings, { thumbnail: true, exportCopy: false });
          return preview({ scanId: album.scanId, assetId, size: 'thumbnail' }, 'agent', signal);
        },
      }, advisePhoto);
      const proposed = report.adjustments && editable ? photoSettings(report.adjustments) : null;
      const unchanged = proposed && JSON.stringify(proposed) === JSON.stringify(settings);
      const note = {
        id: randomUUID(), versionId: version.id, createdAt: now(), request,
        summary: text(report.summary, 4000), model: report.model, inspected: report.inspected, reused: report.reused,
        engine, rendered, before: settings, strength,
        source: rendered ? 'render' : !withImages ? 'text' : args.visualPlan ? 'description' : 'original',
        ...(unchanged ? { unchanged: true } : proposed ? { adjustments: proposed } : {}),
      };
      await check();
      return await transact(() => {
        current(album, args, signal);
        return saveEntry(album, task, id,
          { ...entry, messages: [...(entry.messages ?? []), note] }, signal);
      });
    } finally { running.delete(task.id); }
  }
  async function outputPhoto(album, args, signal) {
    const task = await transact(async () => { await ensureLoaded(); return current(album, args, signal); });
    const previewOnly = args.method === 'savedThumbnail';
    const thumbnail = previewOnly && !args.detail;
    const version = taskVersion(task, args.versionId);
    if (!version || !args.versionId || (version.id !== task.confirmedId && !(previewOnly && version.id === task.currentId)) ||
        !version.items.some(item => item.assetId === args.assetId)) invalid('请核对要导出的已确认版本。');
    const row = album.byAsset.get(args.assetId);
    const entry = task.photoEdits?.[row.assetId];
    const output = outputSource(row, entry, album === sampleAlbum, args.engine);
    if (!output.valid || (args.engine && output.engine !== args.engine)) invalid('照片来源已变化，请重新打开预览。');
    const check = () => checkFiles(album, [row.assetId], signal);
    await check();
    const cameraMatch = output.engine === 'art-camera';
    const source = cameraMatch ? await cameraSource(album, row, signal) : null;
    if (cameraMatch && !source) invalid('缺少机内预览，请重新选择显影方式。');
    // Never take adjustments, paths or output bytes from an export request.
    const result = await editImage(album, row, photoSettings(entry?.saved), signal,
      usesArt(output.engine) ? { cameraMatch, source, thumbnail, exportCopy: !previewOnly } : null,
      previewOnly ? (thumbnail ? 640 : 1440) : undefined);
    await check();
    await transact(() => current(album, args, signal));
    return result;
  }
  function dispatch(args, signal) {
    const album = args.scanId === sample.scanId ? sampleAlbum : scope(args);
    if (album.controller) signal = AbortSignal.any([signal, album.controller.signal]);
    if (args.method === 'savedThumbnail' || args.method === 'exportPick') return outputPhoto(album, args, signal);
    if (PLAN_METHODS.has(args.method) || ['askPhoto', 'savePhotoEdit', 'photoEditImage', 'photoEditSource'].includes(args.method)) return singlePhoto(album, args, signal);
    if (args.method === 'suggestTask') return suggest(album, args, signal);
    return transact(async () => {
      await ensureLoaded();
      guard(album, signal);
      if (args.method === 'openSinglePhoto') return openSingle(album, args.assetId, signal);
      if (args.method === 'refreshArt') return artStatus(true);
      if (args.method === 'listTasks') return { tasks: getAlbumTasks(album).map(task => value(task, album)), ...artStatus() };
      if (args.method === 'syncPhotoEdits' || args.method === 'undoPhotoSync') {
        const task = current(album, args, signal);
        if (running.has(task.id)) fail('BUSY', '请等待当前任务完成。');
        return args.method === 'syncPhotoEdits' ? synchronize(album, task, args, signal) : undoSync(album, task, args, signal);
      }
      if (args.method === 'createTask') return create(album, args, signal);
      return change(album, args, signal);
    });
  }
  // Only the owner dashboard can see these summaries. Folder keys always
  // come from the host's recent list, never from a client-supplied path.
  function recentProjects(keys, signal) {
    if (!keys.length) return [];
    return transact(async () => {
      await ensureLoaded();
      signal.throwIfAborted();
      const projects = [];
      for (const task of records.values()) {
        const folder = keys.indexOf(task.albumKey);
        if (folder < 0) continue;
        const version = taskVersion(task);
        const { updated, photo } = taskActivity(task);
        projects.push({
          id: task.id, name: task.name, folder, updated,
          version: version?.number ?? 0, picks: version?.items.length ?? 0,
          confirmed: !!version && task.confirmedId === version.id, rawOnly: !!task.rawOnly,
          ...(task.confirmedId && task.confirmedId !== version?.id &&
            { exportVersion: taskVersion(task, task.confirmedId)?.number }),
          edit: !!photo, saved: !!(photo && task.photoEdits[photo].saved),
        });
      }
      return projects.sort((a, b) => b.updated.localeCompare(a.updated)).slice(0, 12);
    });
  }
  return { dispatch, fromAnalysis, fromReview, recentProjects };
}
