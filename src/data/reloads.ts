import type { Query, QueryClient, QueryKey } from "@tanstack/react-query";

/** Loading the next page of a list (not the whole list again). */
const loadsNextPage = (query: Query): boolean =>
  query.state.fetchMeta?.fetchMore?.direction !== undefined;

/**
 * Before an optimistic change: stops reloads under `keys`, which would
 * bring the state from before it back. First loads go on, since a
 * cancelled one never starts again and its skeleton would stay.
 *
 * Call the result once the change is through: it reloads what was stopped,
 * and what loaded for the first time meanwhile (maybe without the change).
 * A stopped next page isn't loaded again here; the list asks for it itself.
 */
export async function pauseReloads(
  queryClient: QueryClient,
  ...keys: readonly QueryKey[]
): Promise<() => void> {
  const loading = keys
    .flatMap((queryKey) => queryClient.getQueryCache().findAll({ queryKey }))
    .filter((query) => query.state.fetchStatus !== "idle");
  const again = loading.filter(
    (query) => query.state.data === undefined || !loadsNextPage(query),
  );
  await Promise.all(
    loading
      .filter((query) => query.state.data !== undefined)
      .map((query) =>
        queryClient.cancelQueries({ queryKey: query.queryKey, exact: true }),
      ),
  );
  return () => {
    for (const query of again) {
      const reload = () =>
        queryClient.invalidateQueries({
          queryKey: query.queryKey,
          exact: true,
        });
      // Asked during its first load, a query would only wait for that load.
      if (query.state.data === undefined && query.promise)
        void query.promise.then(reload, () => undefined);
      else void reload();
    }
  };
}
