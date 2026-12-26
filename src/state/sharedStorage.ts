/**
 * Storage for state that several tabs of the web app keep at the same
 * place: each tab writes only what it changed itself, so a tab that still
 * has older values doesn't bring them back.
 */
import type { PersistStorage, StorageValue } from "zustand/middleware";
import { readJson, removeKey, writeJson } from "../lib/storage";

/** What {@link createSharedStorage} returns. */
export interface SharedStorage<S> extends PersistStorage<S> {
  /**
   * Runs a change that takes over what another tab stored: this tab has it
   * now, but didn't make it, so nothing is written.
   */
  readonly adopting: (change: () => void) => void;
}

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Same contents, as stored. */
const same = (a: unknown, b: unknown) =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * What this tab changed (`base` → `own`) applied to what's stored now:
 * field by field for objects, as a whole for everything else.
 */
export function mergeChange(
  base: unknown,
  own: unknown,
  stored: unknown,
): unknown {
  if (same(base, own)) return stored;
  if (!isFields(base) || !isFields(own) || !isFields(stored)) return own;
  const keys = new Set([base, own, stored].flatMap(Object.keys));
  return Object.fromEntries(
    [...keys].flatMap((key) => {
      const value = mergeChange(base[key], own[key], stored[key]);
      return value === undefined ? [] : [[key, value]];
    }),
  );
}

/** Storage for zustand's `persist`, shared with the other tabs. */
export function createSharedStorage<S>(
  storage: Storage | undefined,
): SharedStorage<S> {
  /** What this tab had when it last read, wrote or took over the state. */
  let base: S | undefined;
  let adopting = false;

  return {
    getItem: (name) => {
      const value = readJson(storage, name);
      return isFields(value) && "state" in value
        ? (value as unknown as StorageValue<S>)
        : null;
    },
    setItem: (name, value) => {
      const before = base;
      base = value.state;
      if (adopting || (before !== undefined && same(before, value.state)))
        return;
      const stored = readJson(storage, name);
      const state = mergeChange(
        before,
        value.state,
        isFields(stored) ? stored.state : undefined,
      );
      writeJson(storage, name, { ...value, state });
    },
    removeItem: (name) => {
      removeKey(storage, name);
    },
    adopting: (change) => {
      adopting = true;
      try {
        change();
      } finally {
        adopting = false;
      }
    },
  };
}
