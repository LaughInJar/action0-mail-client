// @vitest-environment node
import { describe, expect, it } from "vitest";
import { waitFor } from "./shared";

describe("waitFor", () => {
  it("ends one wait, not the load the others wait for", async () => {
    let finish: (value: string) => void = () => undefined;
    const shared = new Promise<string>((resolve) => (finish = resolve));
    const leaving = new AbortController();
    const first = waitFor(shared, leaving.signal);
    const second = waitFor(shared, new AbortController().signal);
    const third = waitFor(shared);
    leaving.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    finish("labels");
    expect(await Promise.all([second, third])).toEqual(["labels", "labels"]);
  });

  it("doesn't start waiting once aborted, and passes failures on", async () => {
    await expect(
      waitFor(Promise.resolve("x"), AbortSignal.abort()),
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(
      waitFor(
        Promise.reject(new Error("offline")),
        new AbortController().signal,
      ),
    ).rejects.toThrow("offline");
  });
});
