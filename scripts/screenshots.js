/**
 * Takes the README's screenshots of the demo, light and dark, into
 * docs/screenshots: `node scripts/screenshots.js [scene …]`. Needs the dev
 * server (`npm run dev`), Chrome or Chromium (`CHROME` names another one than
 * the system's) and puppeteer-core, which isn't a dependency (see "README
 * screenshots" in docs/testing.md).
 */
/* global document, window */
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const APP = "http://localhost:5173/?demo";
const CHROME = process.env.CHROME ?? "/usr/bin/google-chrome-stable";
const FOLDER = fileURLToPath(new URL("../docs/screenshots/", import.meta.url));

const DESKTOP = { width: 1360, height: 820, deviceScaleFactor: 2 };
const PHONE = {
  width: 390,
  height: 844,
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};

/** What each picture shows: the window, and the way there from the start. */
const SCENES = {
  inbox: {
    size: DESKTOP,
    show: (page) => openRow(page, "Trip to Lake Como"),
  },
  calendar: {
    size: DESKTOP,
    show: async (page) => {
      await press(page, "g", "c");
      await page.waitForFunction(() =>
        document.body.textContent.includes("Lunch with Sophie"),
      );
    },
  },
  composer: {
    size: DESKTOP,
    show: async (page) => {
      await openRow(page, "Trip to Lake Como");
      // A new mail: a reply's draft would also show in the conversation.
      await press(page, "c");
      await page.waitForSelector('[contenteditable="true"]');
      await settle();
      await page.keyboard.type("anna");
      await page.waitForFunction(() =>
        document
          .querySelector("[role=dialog] [role=listbox]")
          ?.textContent.includes("Anna Berger"),
      );
      await press(page, "Enter");
      await (await page.$("[role=dialog] input[placeholder=Subject]")).click();
      await page.keyboard.type("Hiking on Sunday?");
      await (await page.$('[role=dialog] [contenteditable="true"]')).click();
      await page.keyboard.type(
        "Hi Anna,\n\nthe forecast for Sunday looks great. Shall we take the early train and walk up to the hut?\n\nI'll bring the maps and lunch.",
      );
      // The draft is saved a while after the last key.
      await page.waitForFunction(() =>
        document.querySelector("[role=dialog]")?.textContent.includes("Saved"),
      );
    },
  },
  contacts: {
    size: DESKTOP,
    show: async (page) => {
      await press(page, "g", "p");
      await openRow(page, "Anna Berger");
    },
  },
  palette: {
    size: DESKTOP,
    show: async (page) => {
      await openRow(page, "Trip to Lake Como");
      await page.keyboard.down("Control");
      await page.keyboard.press("k");
      await page.keyboard.up("Control");
      await page.waitForSelector("[role=combobox]");
      await page.keyboard.type("arch");
    },
  },
  "phone-list": { size: PHONE, show: () => undefined },
  "phone-reader": {
    size: PHONE,
    show: (page) => openRow(page, "Trip to Lake Como"),
  },
  "phone-agenda": {
    size: PHONE,
    show: (page) =>
      page.evaluate(() => {
        window.location.hash = "#/calendar/agenda/2026-10-14";
      }),
  },
};

/**
 * No blinking caret, and a thin frame: on GitHub's page a light picture
 * would have no edges.
 */
const LOOK = `
  * { caret-color: transparent }
  html::after {
    content: "";
    position: fixed;
    inset: 0;
    z-index: 2147483647;
    border: 1px solid rgb(128 128 128 / 0.4);
    pointer-events: none;
  }
`;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Lets what was started finish: loading, moving, fading in. A fixed time:
 * after a file changed, Vite reloads the page once, and the requests that
 * cuts off would count as running forever (`waitForNetworkIdle`).
 */
const settle = () => wait(1500);

const press = async (page, ...keys) => {
  for (const key of keys) await page.keyboard.press(key);
};

/** Opens the row (a message, conversation or contact) with this text. */
async function openRow(page, text) {
  const row = await page.waitForFunction(
    (wanted) =>
      Array.from(document.querySelectorAll("[role=option]")).find((option) =>
        option.textContent.includes(wanted),
      ),
    {},
    text,
  );
  await row.click();
}

/** Runs before the app: the same moment and settings every time. */
function prepare() {
  // Frames show mail and have no storage.
  if (window !== window.top) return;
  // A Wednesday morning, after the stand-up (its reminder would cover things).
  const Real = Date;
  const offset = new Real(2026, 9, 14, 10, 12).getTime() - Real.now();
  globalThis.Date = class extends Real {
    constructor(...parts) {
      if (parts.length > 0) super(...parts);
      else super(Real.now() + offset);
    }
    static now() {
      return Real.now() + offset;
    }
  };
  Object.defineProperty(navigator, "languages", {
    get: () => ["en-GB", "en"],
  });
  if (localStorage.getItem("a0.ui") !== null) return;
  localStorage.setItem("a0.settings.notificationsAsked", "true");
  localStorage.setItem(
    "a0.ui",
    JSON.stringify({
      state: { settings: { conversations: true, installOffered: true } },
      version: 1,
    }),
  );
}

async function take(browser, name, scheme) {
  const { size, show } = SCENES[name];
  // A profile of its own: nothing is left from the picture before.
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.evaluateOnNewDocument(prepare);
  await page.setViewport(size);
  await page.emulateMediaFeatures([
    { name: "prefers-color-scheme", value: scheme },
  ]);
  await page.goto(APP);
  await page.waitForSelector("[role=option]");
  await page.addStyleTag({ content: LOOK });
  await settle();
  await show(page);
  await settle();
  await page.screenshot({
    path: `${FOLDER}${name}-${scheme}.webp`,
    type: "webp",
    quality: 85,
  });
  await context.close();
}

const { default: puppeteer } = await import("puppeteer-core").catch(() => {
  console.error(
    "puppeteer-core is missing. Install it without saving it:\n  npm install --no-save puppeteer-core",
  );
  process.exit(1);
});
const answers = await fetch(APP).then(
  (response) => response.ok,
  () => false,
);
if (!answers) {
  console.error("The dev server isn't running. Start it with: npm run dev");
  process.exit(1);
}
const names =
  process.argv.length > 2 ? process.argv.slice(2) : Object.keys(SCENES);
const unknown = names.filter((name) => !Object.hasOwn(SCENES, name));
if (unknown.length > 0) {
  console.error(
    `No scene ${unknown.join(", ")}. There are: ${Object.keys(SCENES).join(", ")}`,
  );
  process.exit(1);
}

mkdirSync(FOLDER, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ["--force-color-profile=srgb"],
});
try {
  for (const name of names)
    for (const scheme of ["light", "dark"]) {
      await take(browser, name, scheme).catch((error) => {
        throw new Error(`${name}-${scheme} failed`, { cause: error });
      });
      console.log(`${name}-${scheme}.webp`);
    }
} finally {
  await browser.close();
}
