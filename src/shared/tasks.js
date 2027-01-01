export const MAX_SELECTION = 20;
export const AI_BATCH_SIZE = 120;
export const QUICK_LIMIT = 36;
export const DETAIL_LIMIT = 24;

export function reviewLimits(mode, count) {
  if (mode === 'full') return { first: count, detail: 0 };
  const detail = mode === 'fine' ? Math.min(count, DETAIL_LIMIT) : 0;
  return { first: detail === count ? 0 : Math.min(count, QUICK_LIMIT), detail };
}

export function isPhoto(item) {
  return item.pair !== 'related';
}

export function hasRaw(item) {
  return item.pair === 'paired' || item.pair === 'raw-only' || item.files.some(file => file.kind === 'raw');
}

export function taskVersion(task, id = task?.currentId) {
  return task?.versions.find(version => version.id === id);
}

// Older tasks have no updatedAt. Derive the latest reachable work from
// their existing timestamps without opening a folder or reviving a scan.
export function taskActivity(task) {
  const version = taskVersion(task);
  let updated = task.updatedAt || task.createdAt || '';
  let editedAt = '', photo = null;
  const selected = new Set(version?.items.map(item => item.assetId));
  for (const [id, entry] of Object.entries(task.photoEdits ?? {})) {
    const dates = [entry.updatedAt, entry.savedAt, entry.messages?.at(-1)?.createdAt, entry.plan?.createdAt];
    for (const date of dates) {
      if (!date) continue;
      if (date > updated) updated = date;
      if (selected.has(id) && date > editedAt) { editedAt = date; photo = id; }
    }
  }
  for (const date of [version?.createdAt, version?.confirmedAt, version?.discussion?.at(-1)?.createdAt]) {
    if (date && date > updated) updated = date;
    if (date && date > editedAt) photo = null;
  }
  if (task.lastAction === 'selection') photo = null;
  return { updated, photo };
}

// Shared by the disclosure and the host. The client cannot supply candidate IDs.
export function replacementRange(task, slot, byId) {
  const current = taskVersion(task);
  const target = current?.items[slot]?.assetId;
  if (!target || task.assetIds.length <= current.items.length + 24) return task.assetIds;
  const chosen = new Set(current.items.map(item => item.assetId));
  const tried = new Set(task.versions.flatMap(v => v.items.map(item => item.assetId)));
  const liked = new Set(task.likedIds);
  const shortlist = new Set();
  const history = new Map(task.versions.map(v => [v.id, v]));
  for (let v = current; v && history.delete(v.id); v = history.get(v.parentId)) {
    if (v.shortlist?.length) { v.shortlist.forEach(id => shortlist.add(id)); break; }
    if (!v.parentId) break;
  }
  const time = Date.parse(byId.get(target)?.capturedAt);
  const index = task.assetIds.indexOf(target);
  const remaining = task.assetIds.flatMap((id, i) => {
    if (chosen.has(id)) return [];
    const row = byId.get(id);
    const gap = Math.abs(Date.parse(row?.capturedAt) - time);
    return [{ id, distance: Number.isFinite(gap) ? gap : 1e14 + Math.abs(i - index),
      rank: 16 * Number(tried.has(id)) + 8 * Number(!row?.hasPreview) - 4 * Number(liked.has(id)) - 2 * Number(shortlist.has(id)) }];
  });
  remaining.sort((a, b) => a.rank - b.rank || a.distance - b.distance);
  const selected = remaining.slice(0, 24);
  return [...chosen, ...selected.map(entry => entry.id)];
}

export function editableSlots(task, slot) {
  const current = taskVersion(task);
  return Array.from({ length: task.count }, (_, i) => i)
    .filter(i => (slot == null || slot === i) && !task.lockedIds.includes(current?.items[i]?.assetId));
}

export function matchesLocks(task, items) {
  const current = taskVersion(task);
  return !current || current.items.every((item, i) =>
    !task.lockedIds.includes(item.assetId) || items[i]?.assetId === item.assetId);
}

// A conversation is read-only unless the author asks to change the picks.
// A position or an aesthetic preference alone is not a replacement request.
export function requestsPickChange(input, intent) {
  const text = input.trim();
  if (intent.discuss || /[？?]$|不(?:要|想|用|必)?(?:再)?(?:换|改|重选)|先别|只问|要不要|该不该|是不是|哪张|是否|为什么|^(?:why|should|which|what if)\b/i.test(text)) return false;
  return intent.reverse || intent.lockOnly || 'compare' in intent || intent.count != null ||
    /只换|替换|换掉|换成|换一?张|换个|换第|重选|重挑|重新(?:挑|选)|再(?:挑|选)|另选|再来一版|挑出|选出|找相似|\b(?:replace|swap|reselect|pick again|new version)\b/i.test(text);
}

// Resolve explicit controls before handing aesthetic choices to the model. Nothing
// inferred here can ever confirm a version or remove an existing lock.
export function taskIntent(task, text) {
  const active = taskVersion(task);
  if (!active) return {};
  const request = text.toLowerCase().replace(/\s+/g, ' ').trim();
  if (/^(?:撤销|换回去|看(?:看)?上一版|(?:回到|换回|对比|和)?上一版(?:对比)?|previous version)[。！!]?$/i.test(request)) {
    return { compare: active.parentId };
  }
  if (/^(?:看(?:看)?|对比|回到|换回|和)?(?:之前)?已确认的?(?:版本|那版|照片)?(?:对比)?[。！!]?$/i.test(request)) {
    return { compare: task.confirmedId };
  }
  if (/^(?:对调(?:前后)?顺序|倒过来|反过来|reverse order)[。！!]?$/i.test(request)) return { reverse: true };
  // An ordinal in an editing question belongs to the displayed version, not
  // the album or the editable (unlocked) subset.
  const refs = [...request.matchAll(/(?:第\s*([一二两三四五六七八九十\d]+)\s*[张幅个]|(?:图|照片|photo|image|shot)\s*#?\s*([一二两三四五六七八九十\d]+)|(?:^|[，, ])(\d+)\s*号)/gi)];
  // A request to find pictures for retouching still belongs to selection.
  const changingPicks = /只换|替换|换掉|换成|换一?张|^换|重选|再选|重新选|找相似|加一张|锁定(?!的)|解锁|挑出|选出(?!来的)|[挑选](?:几|[一二两三四五六七八九十\d]+)张|换个|调换|\b(?:replace|swap|choose|select)\b/.test(request);
  const retouch = /修图|修片|精修|后期|调色|调光|调亮|调暗|调暖|调冷|提亮|压暗|降噪|调参|裁剪|裁切|润色|调一?下|调成|调一调|修成|修第|修这张|处理第|处理这张|处理一下|单张处理|修照片|修一?下|修一?修|(?:怎么|如何).{0,4}(?:修|处理|调)|编辑|修饰|\b(?:edit|retouch|crop|post-process|brighten|darken)\b/i.test(request);
  const question = /[?？]$|怎么样|怎么看|好不好|有什么问题|是否|合适吗|建议|怎么|如何|好在哪|为什么|\b(?:how|why|what)\b/.test(request);
  const details = /曝光|阴影|高光|色温|亮一点|暗一点|饱和|构图|对比度|处理|锐化|调整|冷一点|暖一点|黑白|白平衡|色调/;
  if (!retouch && /为什么选|为啥选|怎么选的|选片理由|why (?:did you |do you )?(?:pick|choose)/.test(request)) return { discuss: true };
  if (!changingPicks && (retouch || (refs.length && (question || details.test(request))))) {
    const positions = [...new Set(refs.map(m => number(m[1] || m[2] || m[3]) - 1))];
    if (positions.some(i => !active.items[i])) return { missing: true };
    if (positions.length > 1 || /[一二三四五六七八九十\d][、和及与][一二三四五六七八九十\d]|这组|这几张|所有照片|整组/.test(request)) return { discuss: true };
    if (positions.length === 1) return { photo: positions[0] };
    return active.items.length === 1 ? { photo: 0 } : { choosePhoto: true };
  }
  if (/^(?:为什么|为啥|解释|说说|分析一下|能解释|这组怎么样|why\b|explain\b)|(?:怎么选的|选片理由|有什么区别|好在哪)[？?。]?$/i.test(request)) {
    return { discuss: true };
  }
  function number(token) {
    if (/^\d+$/.test(token)) return Number(token);
    const digits = '零一二三四五六七八九';
    if (token === '两') return 2;
    if (token === '二十') return 20;
    if (token === '十') return 10;
    if (token.length === 2 && token[0] === '十') return 10 + digits.indexOf(token[1]);
    return token.length === 1 ? digits.indexOf(token) : NaN;
  }
  const options = {};
  if (/(?:从|就|只在)?(?:这|本|当前)\s*(?:[一二两三四五六七八九十\d]+\s*张|一?版本?|组|几张)(?:照片)?\s*(?:中|里|内|精简|挑|选)|\b(?:from|within) (?:these|this (?:version|set))\b/.test(request)) options.fromCurrent = true;
  const more = request.match(/(?:再加|加上|多选|补|增加|添加)\s*([一二两三四五六七八九十\d]+)\s*张/);
  const less = request.match(/(?:少选|少|减|减少|拿掉|去掉)\s*([一二两三四五六七八九十\d]+)\s*张/);
  const total = request.match(/(?:改成|[选挑]出|只留|缩到|减少?到|精简到|精简成|扩到|重新选|只选|[里中内]再?[选挑]|^选|^挑|[，, ](?:再)?[选挑])\s*([一二两三四五六七八九十\d]+)\s*张/);
  if (more) { options.count = task.count + number(more[1]); options.addOnly = true; }
  else if (less) options.count = task.count - number(less[1]);
  else if (total) options.count = number(total[1]);
  if (/^(?:请|帮我)?(?:精简到|精简成|只留|缩到|减到|减少到)/.test(request)) options.fromCurrent = true;
  const keep = request.match(/^(?:保留|锁定|固定|留下)\s*第\s*([一二两三四五六七八九十\d]+)\s*张/);
  if (keep) {
    const item = active.items[number(keep[1]) - 1];
    if (!item) return { missing: true };
    options.pinIds = [item.assetId];
    options.lockOnly = /^[。！!]*$/.test(request.slice(keep[0].length));
  }
  const target = request.match(/(?:只换|替换|换掉|把|换)\s*第\s*([一二两三四五六七八九十\d]+)\s*张/) ??
    request.match(/第\s*([一二两三四五六七八九十\d]+)\s*张\s*(?:再)?(?:换|替换)/);
  if (target) {
    options.slot = number(target[1]) - 1;
    if (!active.items[options.slot]) return { missing: true };
  }
  return options;
}

// A thumbnail, an original and its RAW partner always represent one choice.
export function selectedIn(tasks, assetId) {
  const includes = version => version?.items.some(item => item.assetId === assetId);
  return tasks.flatMap(task => {
    if (task.stale) return [];
    const confirmed = includes(taskVersion(task, task.confirmedId));
    const current = includes(taskVersion(task));
    return confirmed || current ? [{ task, confirmed, current }] : [];
  });
}
