// Scheduling only; each job owns the existing download task and its cleanup.
export function createBatchQueue(run, changed = () => {}, concurrency = 5) {
  const waiting = new Set(), active = new Map();
  let paused = false;
  function pump() {
    if (paused) return;
    while (active.size < concurrency && waiting.size) {
      const job = waiting.values().next().value;
      waiting.delete(job);
      const controller = new AbortController();
      active.set(job, controller); job.state = 'running'; changed(job);
      Promise.resolve().then(() => { controller.signal.throwIfAborted(); return run(job, controller.signal); }).then(() => {
        job.state = controller.signal.aborted ? 'stopped' : 'done';
      }, error => { job.state = controller.signal.aborted ? 'stopped' : 'failed'; job.error = error.message; }).finally(() => {
        active.delete(job); changed(job); pump();
      });
    }
  }
  return {
    add(job) {
      if (active.has(job) || waiting.has(job)) return;
      job.state = 'queued'; job.error = ''; waiting.add(job); changed(job); pump();
    },
    stop(job) {
      if (waiting.delete(job)) { job.state = 'stopped'; changed(job); }
      active.get(job)?.abort();
    },
    stopAll() {
      paused = true;
      const queued = [...waiting];
      waiting.clear();
      for (const job of queued) { job.state = 'stopped'; changed(job); }
      for (const controller of active.values()) controller.abort();
      paused = false;
    },
    get busy() { return active.size > 0 || waiting.size > 0; }
  };
}
