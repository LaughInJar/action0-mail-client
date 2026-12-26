import { describe, expect, it, vi } from "vitest";
import { linkFollower, startVault } from "./common";

describe("links in the native apps", () => {
  it("open outside, phone numbers too, and write mail", () => {
    const openExternal = vi.fn();
    const compose = vi.fn();
    const follow = linkFollower(openExternal, compose);
    expect(follow("https://example.org/a")).toBe(true);
    expect(follow("tel:+43123456")).toBe(true);
    expect(openExternal.mock.calls).toEqual([
      ["https://example.org/a"],
      ["tel:+43123456"],
    ]);
    expect(follow("mailto:anna@example.org")).toBe(true);
    expect(compose).toHaveBeenCalledWith("mailto:anna@example.org");
    // Handled, by going nowhere.
    expect(follow("file:///etc/passwd")).toBe(true);
    expect(openExternal).toHaveBeenCalledTimes(2);
    expect(follow(`${window.location.origin}/#/x`)).toBe(false);
  });
});

describe("the vault", () => {
  it("counts as open when an app can't tell", async () => {
    const call = vi.fn(() => Promise.reject(new Error("no such command")));
    const { state } = await startVault(call);
    expect(state).toEqual({ locked: false, waiting: false });
  });

  it("asks the keychain again, quietly or not", async () => {
    const call = vi.fn((command: string) =>
      Promise.resolve({ locked: command === "vault_state", waiting: false }),
    );
    const vault = await startVault(call as never);
    expect(vault.state.locked).toBe(true);
    expect(await vault.unlock(true)).toEqual({ locked: false, waiting: false });
    expect(call).toHaveBeenLastCalledWith("vault_unlock", { quiet: true });
  });
});
