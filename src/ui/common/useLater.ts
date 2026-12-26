import { useEffect, useState } from "react";

/** How long "Later" hides an offer. */
export const LATER_MS = 24 * 60 * 60 * 1000;

/**
 * "Later" on an offer that keeps standing, e.g. a new version: hides it
 * for a day, or until something newer than `offered` comes up.
 */
export function useLater(offered: string | undefined): {
  readonly hidden: boolean;
  readonly later: () => void;
} {
  const [put, setPut] = useState<string>();
  useEffect(() => {
    if (put === undefined) return;
    const timer = setTimeout(() => {
      setPut(undefined);
    }, LATER_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [put]);
  return {
    hidden: put !== undefined && put === offered,
    later: () => {
      setPut(offered);
    },
  };
}
