/** Simple concurrency limiter with abort support. */
export function createLimiter(max: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  const next = () => {
    if (active >= max) return;
    const job = queue.shift();
    if (job) job();
  };
  return function run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        if (signal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          next();
          return;
        }
        active++;
        fn()
          .then(resolve, reject)
          .finally(() => {
            active--;
            next();
          });
      };
      queue.push(start);
      signal?.addEventListener('abort', () => {
        const i = queue.indexOf(start);
        if (i >= 0) {
          queue.splice(i, 1);
          reject(new DOMException('Aborted', 'AbortError'));
        }
      });
      next();
    });
  };
}

export const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';
