// Shared by the disclosure and the host. Dates, locks, counts, filters and
// editing instructions are enforced separately, never delegated to the planner.
export function selectionIntent(request, goal = '', replacing = false) {
  const text = request.trim();
  const strategy = !replacing ? 'set' :
    /换个?场景|换个?地方|不同场景|太像|别的场景|不要重复|different scene|less similar/i.test(text) ? 'different' :
    /表情|眼睛|睁眼|闭眼|连拍|同一?场景|动作更|笑得|同一?组|expression|eyes|burst/i.test(text) ? 'burst' :
    /远景|全景|特写|近景|环境|背景|换成|换为|改成|换个角度|wide shot|close.up|background/i.test(text) ? 'subject' : 'similar';
  const clauses = value => value.split(/[，、。！？；,;!\n]|(?:再|另外|补充|包括|以及|还有|搭配)/u)
    .map(part => part.trim()
      .replace(/^(?:只)?换\s*第\s*[零一二两三四五六七八九十\d]+\s*张|^(?:保留|其他)(?:其余|其他)?照片|^这几张太像了$/u, '')
      .replace(/(?:(?:今年|去年|20\d\d年)\s*?[零一二三四五六七八九十\d]+月?(?:至|到|[-~])?[零一二三四五六七八九十\d]*月)/g, '')
      .replace(/^(?:请|从|帮我|给我|我想要?|我要|找出?|挑选?|选出?|只选|保留|只换|替换|换掉|换成|换一?张|把|第|一共|需要|以|有几张|最好有|拍了|[零一二两三四五六七八九十几\d]+\s*张|照片里|换成|换为|\s)+/u, '')
      .replace(/(?:用于|适合|准备)?发(?:到)?朋友圈|(?:准备|适合)?做一组故事|不[要想]重复|有点?故事感|按.*?排列|值得精修|精修的?|RAW|JPEG|为主|尽量选|自然生动的画面|保留其他照片/gi, '')
      .replace(/^(?:只|的|一些|所有|能体现)|(?:的照片|的图片|的画面|的|照片|几张|一些|一点|些|吧|。)+$/gu, '').trim())
    .filter(q => q.length > 1 && !/^(?:好看|精彩|最好看|最好|漂亮|满意|喜欢|更?自然|画面自然|背景干净|挑选|不变|锁定|换个场景|不同场景|只换|精选|[一二三四五六七八九十\d]+)$/.test(q))
    .filter(q => !/^(?:不要|排除|避免|不含|去掉|没有|别选|不选)/.test(q));
  const queries = [...new Set(clauses(text))];
  if (goal && request !== goal && (!queries.length || (replacing && strategy !== 'subject'))) {
    for (const q of clauses(goal)) if (!queries.includes(q)) queries.push(q);
  }
  const complex = queries.length > 1 || text.length > 32 ||
    /故事感|有故事|开场|结尾|多样|叙事|远中近|系列|storytelling|photo story/i.test(text);
  const question = /[?？]$|^(?:为什么|怎么|哪天|哪台|多少|统计|概括|分析一下|why |how many )/i.test(text);
  return { strategy, complex: complex && !question, question,
    queries: queries.slice(0, 6).map((q, i) => ({ text: q.slice(0, 64), weight: i === 0 ? 1 : 0.75 })) };
}
