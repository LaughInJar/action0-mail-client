/** Runs a task once a slot is free. */
export type Limiter = <T>(task: () => Promise<T>) => Promise<T>;

/** Creates a limiter that runs at most `maxConcurrent` tasks at the same time, first come, first served. */
export function createLimiter(maxConcurrent: number): Limiter {
  /** Slots taken, those being handed to a waiting task included. */
  let active = 0;
  const queue: (() => void)[] = [];

  const release = () => {
    const next = queue.shift();
    // Straight to the next in line: a free slot could go to someone else
    // before it wakes up, and then two would run on it.
    if (next) next();
    else active--;
  };

  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= maxConcurrent)
      await new Promise<void>((resolve) => queue.push(resolve));
    else active++;
    try {
      return await task();
    } finally {
      release();
    }
  };
}
