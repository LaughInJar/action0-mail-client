import { describe, expect, it, vi } from "vitest";
import { linkFollower, startVault, withBase64Bodies } from "./common";
import type { Invoke } from "./nativeFetch";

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

describe("commands with bytes on Android", () => {
  function setup() {
    const plain = vi.fn(() => Promise.resolve("answer"));
    return { plain, invoke: withBase64Bodies(plain as unknown as Invoke) };
  }

  it("send them as base64, with the same headers", async () => {
    const { plain, invoke } = setup();
    const options = { headers: { "x-a0-request": "meta" } };
    const bytes = new Uint8Array([0, 104, 255]);
    expect(await invoke("net_fetch", bytes, options)).toBe("answer");
    expect(plain).toHaveBeenLastCalledWith(
      "net_fetch",
      { base64: "AGj/" },
      options,
    );
    // A file comes as a buffer, and a view may show only a part of one.
    await invoke("mobile_open_file", bytes.buffer, options);
    expect(plain).toHaveBeenLastCalledWith(
      "mobile_open_file",
      { base64: "AGj/" },
      options,
    );
    await invoke("imap_send", bytes.subarray(1), options);
    expect(plain).toHaveBeenLastCalledWith(
      "imap_send",
      { base64: "aP8=" },
      options,
    );
  });

  it("send an empty body as one", async () => {
    const { plain, invoke } = setup();
    await invoke("net_fetch", new Uint8Array());
    expect(plain).toHaveBeenCalledWith("net_fetch", { base64: "" }, undefined);
  });

  it("leave everything else alone", async () => {
    const { plain, invoke } = setup();
    const args = { id: 7 };
    await invoke("net_abort", args);
    expect(plain).toHaveBeenLastCalledWith("net_abort", args, undefined);
    await invoke("mobile_info");
    expect(plain).toHaveBeenLastCalledWith("mobile_info", undefined, undefined);
  });
});
