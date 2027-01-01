import { randomUUID } from 'node:crypto';
import { PHOTO_CONTROLS, photoSettings } from '../shared/adjustments.js';

export const PLAN_METHODS = new Set(['planPhoto', 'applyPhotoStep', 'reviewPhotoStep']);
const LIMIT = 3;
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function invalid(message) {
  throw Object.assign(new Error(message), { code: 'INVALID_EDIT_PLAN' });
}
function sentence(value, length = 500) {
  if (typeof value !== 'string' || !value.trim()) invalid('AI 返回的修图步骤不完整，请重试。');
  return value.trim().slice(0, length);
}

// Never execute a model command. A step can only set absolute values for
// these six controls. Unspecified controls carry forward from the last frame.
function step(input, before) {
  const patch = {};
  for (const [key] of PHOTO_CONTROLS) {
    const value = input?.adjustments?.[key];
    if (value === undefined) continue;
    if (!Number.isFinite(value)) invalid('修图参数必须是数字。');
    patch[key] = value;
  }
  if (!Object.keys(patch).length) invalid('没有收到可用的修图参数。');
  const adjustments = photoSettings({ ...before, ...patch });
  return { title: sentence(input.title, 56), reason: sentence(input.reason, 280),
    check: sentence(input.check, 180), before, adjustments };
}

function sequence(inputs, initial) {
  const result = [];
  let before = initial;
  for (const input of inputs) {
    const candidate = step(input, before);
    if (equal(candidate.adjustments, before)) continue;
    result.push(candidate);
    before = candidate.adjustments;
  }
  return result;
}

export async function editPlan({ entry, args, versionId, settings, request, modelKey, render, decide, signal }) {
  const creating = args.method === 'planPhoto';
  const applying = args.method === 'applyPhotoStep';
  const plan = entry.plan;
  const route = modelKey?.();
  const guard = () => {
    signal.throwIfAborted();
    if (!route || route !== modelKey?.() || (!creating && route !== plan?.route)) {
      invalid('模型已变更，请用当前模型重新制定计划。');
    }
  };
  guard();
  const inspect = async (phase, evidence) => {
    if (args.withImages !== true || args.reviewRender !== true || args.visualPlan) {
      invalid('分步修图需要允许 AI 查看当前效果缩略图。');
    }
    const answer = await decide({ phase, evidence, guard });
    guard();
    return answer;
  };
  if (creating) {
    const answer = await inspect('plan', {});
    if (!Array.isArray(answer.steps) || answer.steps.length > LIMIT) invalid('修图计划应包含 0 到 3 个步骤，请重试。');
    const steps = sequence(answer.steps, settings);
    return { ...entry, plan: { id: randomUUID(), versionId, engine: args.engine, request, model: answer.model, route,
      initial: settings, summary: sentence(answer.summary), steps, index: 0, state: steps.length ? 'ready' : 'done' } };
  }
  if (!plan || args.planId !== plan.id || versionId !== plan.versionId || args.engine !== (plan.engine ?? 'art') ||
      args.step !== plan.index || plan.index >= LIMIT || plan.state !== (applying ? 'ready' : 'review')) {
    invalid('这一步已失效，请查看最新的修图计划。');
  }
  const index = plan.index;
  const current = plan.steps[index];
  if (!current || !equal(settings, applying ? current.before : current.adjustments)) {
    invalid('当前参数已变化，请恢复计划中的效果，或按新要求重新规划。');
  }
  const steps = [...plan.steps];
  const messages = [...(entry.messages ?? [])];
  if (applying) {
    // Commit a candidate only after ART actually rendered it. A model failure
    // in the subsequent review must leave this version available for inspection.
    const result = await render(current.adjustments);
    guard();
    const id = randomUUID();
    steps[index] = { ...current, id, elapsedMs: result.elapsedMs };
    messages.push({ id, planId: plan.id, step: index, versionId, createdAt: new Date().toISOString(),
      request: plan.request, title: current.title, summary: current.reason, check: current.check,
      before: current.before, adjustments: current.adjustments, engine: args.engine, model: plan.model, inspected: 0 });
    return { ...entry, messages, plan: { ...plan, steps, state: 'review' } };
  }

  const answer = await inspect('review', { step: index + 1, maxSteps: LIMIT,
    current, remaining: steps.slice(index + 1).map(({ title, adjustments }) => ({ title, adjustments })) });
  if (!['finish', 'continue', 'revise'].includes(answer.action)) invalid('没有收到明确的复查结果，请重试。');
  const review = sentence(answer.summary);
  const messageIndex = messages.findIndex(m => m.id === current.id && m.planId === plan.id);
  if (messageIndex < 0) invalid('找不到这一步的渲染记录。');
  const next = index + 1;
  const proposed = steps.slice(next).map(s => s.title);
  let stop = answer.action === 'finish' ? 'finish' : next >= LIMIT ? 'limit' : '';
  if (!stop && answer.action === 'revise') {
    const correction = step(answer.next, settings);
    // Replace the outstanding proposal, without silently applying stale
    // absolute values after a course correction.
    steps.splice(next, steps.length - next, correction);
  }
  if (!stop && next >= steps.length) stop = 'complete';
  if (!stop && [plan.initial, ...steps.slice(0, next).map(s => s.adjustments)]
      .some(previous => equal(previous, steps[next].adjustments))) stop = 'repeat';
  if (stop) steps.length = next;
  const finding = { review };
  if (answer.action === 'revise' || (stop && proposed.length)) {
    finding.revision = { previous: proposed, replacement: steps[next]?.title ?? '' };
  }
  messages[messageIndex] = { ...messages[messageIndex], ...finding, inspected: 1, rendered: true };
  steps[index] = { ...current, ...finding };
  return { ...entry, messages, plan: { ...plan, steps, index: next, state: stop ? 'done' : 'ready', stop } };
}
