// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createLimiter } from "./limiter";

describe("createLimiter", () => {
  it("never runs more than allowed, also when one ends as another comes", async () => {
    const limit = createLimiter(2);
    let running = 0;
    let most = 0;
    const started: number[] = [];
    const task = (name: number) => async () => {
      started.push(name);
      most = Math.max(most, ++running);
      for (let step = 0; step < 5; step++) await Promise.resolve();
      running--;
    };
    // New ones come at every point of the others' ending.
    const jobs: Promise<void>[] = [];
    for (let name = 0; name < 40; name++) {
      jobs.push(limit(task(name)));
      await Promise.resolve();
    }
    await Promise.all(jobs);
    expect(most).toBe(2);
    expect(started).toEqual([...started].sort((a, b) => a - b));
    expect(started).toHaveLength(40);
  });

  it("goes on after a task that fails", async () => {
    const limit = createLimiter(1);
    await expect(limit(() => Promise.reject(new Error("no")))).rejects.toThrow(
      "no",
    );
    await expect(limit(() => Promise.resolve("yes"))).resolves.toBe("yes");
  });
});
