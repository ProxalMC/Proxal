/** How long output waits for what belongs with it. A lookup that never answers must delay it, not lose it. */
const LIMIT_MS = 3000;

/** Resolves with the promise, or once that has taken too long. */
export function settle(work: Promise<void> | undefined): Promise<void> {
  if (!work) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, LIMIT_MS);
    timer.unref?.();
    const done = (): void => { clearTimeout(timer); resolve(); };
    work.then(done, done);
  });
}
