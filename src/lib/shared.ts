/**
 * Waits for a load that others wait for too (an address asked once, a
 * calendar file several views read): `signal` ends this wait, not the load,
 * which would fail the others with it. Start such a load without a signal.
 */
export function waitFor<T>(
  shared: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return shared;
  return new Promise<T>((resolve, reject) => {
    const stop = () => {
      reject(signal.reason as Error);
    };
    if (signal.aborted) {
      stop();
      return;
    }
    signal.addEventListener("abort", stop, { once: true });
    shared.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", stop);
    });
  });
}
