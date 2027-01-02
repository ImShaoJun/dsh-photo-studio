import { Worker } from 'node:worker_threads';
import { once } from 'node:events';

// One active inference, at most one prefetched batch. Release the session on
// the worker thread after an in-flight native call finishes, not in its middle.
export function createClipRuntime(directory, idleMs = 120_000) {
  let worker, idle, tail = Promise.resolve(), generation = 0;
  async function release() {
    const current = worker;
    if (!current) return;
    worker = null;
    current.ref();
    const exited = once(current, 'exit').catch(() => {});
    const timeout = setTimeout(() => void current.terminate(), 5000);
    current.postMessage({ close: true });
    try { await exited; } finally { clearTimeout(timeout); }
  }
  function enqueue(work) {
    const result = tail.then(work);
    tail = result.catch(() => {});
    return result;
  }
  function stop() {
    clearTimeout(idle);
    generation++;
    return enqueue(release);
  }
  function run(payload, signal) {
    const ticket = generation;
    clearTimeout(idle);
    return enqueue(async () => {
      signal.throwIfAborted();
      if (ticket !== generation) throw new Error('Search interrupted.');
      worker ??= new Worker(new URL('./clip-worker.js', import.meta.url), {
        workerData: { directory }, execArgv: [],
      });
      const current = worker;
      current.ref();
      let reply;
      try {
        reply = await new Promise((resolve, reject) => {
          const finish = (error, value) => {
            clearTimeout(timer);
            current.off('message', message);
            current.off('exit', exit);
            current.off('error', failure);
            if (error) reject(error); else resolve(value);
          };
          const message = data => finish(data.error ? new Error(data.error) : null, data.result);
          const failure = error => finish(error);
          const exit = () => failure(new Error('Search worker stopped.'));
          const timer = setTimeout(() => failure(new Error('Local inference timed out.')), 120_000);
          current.once('message', message).once('exit', exit).once('error', failure);
          current.postMessage(payload);
        });
      } catch (error) {
        worker = null;
        await current.terminate();
        throw error;
      }
      current.unref();
      clearTimeout(idle);
      if (ticket === generation) idle = setTimeout(() => void enqueue(release), idleMs).unref();
      signal.throwIfAborted();
      return reply;
    });
  }
  return { stop, images: (images, signal) => run({ images }, signal), text: (query, signal) => run({ query }, signal) };
}
