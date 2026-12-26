import { describe, expect, it, vi } from "vitest";
import { startPwa } from "./pwa";

/** A page with a service worker of a new version waiting. */
function pageWithUpdate() {
  const waiting = { state: "installed", postMessage: vi.fn() };
  const registration = {
    waiting,
    addEventListener: vi.fn(),
    update: () => Promise.resolve(),
  };
  const target = new EventTarget();
  const workers = Object.assign(new EventTarget(), {
    controller: {},
    register: () => Promise.resolve(registration),
  });
  const reload = vi.fn();
  const win = Object.assign(target, {
    navigator: { serviceWorker: workers, userAgent: "", maxTouchPoints: 0 },
    document: new EventTarget(),
    location: { reload, origin: "https://mail.example.com" },
    matchMedia: () => ({ matches: false }),
    setInterval: () => 0,
  }) as unknown as Window;
  return { win, waiting, workers, reload };
}

describe("a new version of the web app", () => {
  it("takes over when asked, then the page reloads", async () => {
    const { win, waiting, workers, reload } = pageWithUpdate();
    const { controls } = startPwa({ register: true, window: win });
    win.dispatchEvent(new Event("load"));
    await vi.waitFor(() => {
      expect(controls.updateReady()).toBe(true);
    });
    controls.reload();
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: "skip-waiting" });
    expect(reload).not.toHaveBeenCalled();
    workers.dispatchEvent(new Event("controllerchange"));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("that another tab switched to already only needs a reload here", async () => {
    const { win, waiting, workers, reload } = pageWithUpdate();
    const { controls } = startPwa({ register: true, window: win });
    win.dispatchEvent(new Event("load"));
    await vi.waitFor(() => {
      expect(controls.updateReady()).toBe(true);
    });
    waiting.state = "activated";
    workers.dispatchEvent(new Event("controllerchange"));
    expect(reload).not.toHaveBeenCalled();
    controls.reload();
    expect(waiting.postMessage).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
