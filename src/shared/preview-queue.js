// Limit simultaneous preview work while sharing identical pending requests.
export function createPreviewQueue(limit = 2) {
  let active = 0, closed = false;
  const waiting = [], pending = new Map();
  function pump() {
    while (!closed && active < limit && waiting.length) {
      const item = waiting.shift(); active++;
      Promise.resolve().then(item.task).then(item.resolve, item.reject).finally(() => { active--; pending.delete(item.key); pump(); });
    }
  }
  return {
    run(key, task, priority = false) {
      if (closed) return Promise.reject(new Error('Preview queue closed'));
      if (pending.has(key)) return pending.get(key);
      const promise = new Promise((resolve, reject) => { const item = { key, task, resolve, reject }; priority ? waiting.unshift(item) : waiting.push(item); });
      pending.set(key, promise); pump(); return promise;
    },
    close() { closed = true; for (const item of waiting.splice(0)) { pending.delete(item.key); item.reject(new Error('Preview queue closed')); } },
  };
}
