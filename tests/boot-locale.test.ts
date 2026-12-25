import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { JSDOM } from "jsdom";

const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
const watchdog = fs.readFileSync(new URL("../public/boot-watchdog.js", import.meta.url), "utf8");

for (const [locale, lang, splash, failure, reload] of [
  ["ko", "ko", "V& Code 시작 중…", "V& Code를 시작하지 못했습니다", "다시 불러오기"],
  ["en", "en", "Starting V& Code…", "Failed to start V& Code", "Reload"],
  ["zh", "zh-CN", "正在启动 V& Code…", "V& Code 启动失败", "重新加载"],
  ["unknown", "zh-CN", "正在启动 V& Code…", "V& Code 启动失败", "重新加载"],
]) {
  test(`boot and recovery use saved ${locale} before the module loads`, () => {
    const dom = new JSDOM(html, { url: "https://ccgui.test", runScripts: "outside-only" });
    try {
      dom.window.localStorage.setItem("ccgui-next.language", locale);
      dom.window.eval(watchdog);
      assert.equal(dom.window.document.documentElement.lang, lang);
      assert.equal(dom.window.document.querySelector("#boot-splash span")?.textContent, splash);
      dom.window.__ccguiShowBootFailure("diagnostic reason");
      assert.equal(dom.window.document.querySelector("h1")?.textContent, failure);
      assert.equal(dom.window.document.querySelector("button")?.textContent, reload);
      assert.equal(dom.window.document.querySelector(".boot-failure-reason")?.textContent, "diagnostic reason");
    } finally {
      dom.window.close();
    }
  });
}

test("blocked startup storage still renders a safe default", () => {
  const dom = new JSDOM(html, { runScripts: "outside-only" });
  try {
    assert.doesNotThrow(() => dom.window.eval(watchdog));
    assert.equal(dom.window.document.documentElement.lang, "zh-CN");
    assert.equal(dom.window.document.querySelector("#boot-splash span")?.textContent, "正在启动 V& Code…");
  } finally {
    dom.window.close();
  }
});

const JOURNAL_KEY = "vand:bug-journal";

function createBoot(configure?: (window: JSDOM["window"]) => void) {
  const dom = new JSDOM(html, { url: "https://app.test", runScripts: "outside-only" });
  const timers: { callback: () => void; delay: number }[] = [];
  dom.window.setTimeout = ((callback: () => void, delay = 0) => {
    timers.push({ callback, delay });
    return timers.length;
  }) as typeof dom.window.setTimeout;
  dom.window.localStorage.setItem("vand:bug-version", "1.0.0");
  configure?.(dom.window);
  dom.window.eval(watchdog);
  return {
    dom,
    run(delay: number) {
      const due = timers.filter(timer => timer.delay === delay);
      for (const timer of due) {
        timers.splice(timers.indexOf(timer), 1);
        timer.callback();
      }
    },
    entries() {
      return JSON.parse(dom.window.localStorage.getItem(JOURNAL_KEY) || "[]");
    },
  };
}

test("standalone timeout persists a safe BootTimeout and keeps the old local reason", () => {
  const boot = createBoot(window => {
    window.localStorage.setItem("ccgui:last-crash", JSON.stringify({ source: "render", message: "old local reason" }));
  });
  try {
    boot.run(8000);
    const [entry] = boot.entries();
    assert.equal(entry.source, "boot");
    assert.equal(entry.kind, "BootTimeout");
    assert.equal(entry.location, "");
    assert.equal(entry.version, "1.0.0");
    assert.equal(entry.count, 1);
    assert.equal(new Date(entry.lastAt).toISOString(), entry.lastAt);
    assert.deepEqual(Object.keys(entry).sort(), ["count", "firstAt", "kind", "lastAt", "location", "platform", "source", "version"]);
    assert.equal(boot.dom.window.document.querySelector(".boot-failure-reason")?.textContent, "[render] old local reason");
    assert.ok(!JSON.stringify(entry).includes("old local reason"));
  } finally { boot.dom.window.close(); }
});

test("successful mount produces no boot entry", () => {
  const boot = createBoot();
  try {
    boot.dom.window.document.documentElement.dataset.appMounted = "1";
    boot.run(8000);
    assert.deepEqual(boot.entries(), []);
  } finally { boot.dom.window.close(); }
});

test("early errors strip message frames and persist only safe stack coordinates once", () => {
  const boot = createBoot();
  try {
    const message = "private-token /home/private\n    at /message/private.js:999:888";
    const error = new boot.dom.window.TypeError(message);
    error.stack = `TypeError: ${message}\n    at render (https://app.test/assets/private-chunk.js:12:34)`;
    boot.dom.window.dispatchEvent(new boot.dom.window.ErrorEvent("error", { message, error }));
    boot.run(0);
    boot.run(8000);
    assert.equal(boot.entries().length, 1);
    assert.equal(boot.entries()[0].kind, "TypeError");
    assert.equal(boot.entries()[0].location, "12:34");
    const persisted = boot.dom.window.localStorage.getItem(JOURNAL_KEY)!;
    for (const text of ["private", "app.test", "assets", "999:888", "userAgent", "stack", "message"]) {
      assert.ok(!persisted.includes(text));
    }
    assert.equal(boot.dom.window.document.querySelector(".boot-failure-reason")?.textContent, message);
  } finally { boot.dom.window.close(); }
});

test("module resource failure is ChunkLoadError and image failures stay outside the journal", () => {
  const boot = createBoot();
  try {
    const image = boot.dom.window.document.createElement("img");
    boot.dom.window.document.body.appendChild(image);
    image.dispatchEvent(new boot.dom.window.Event("error"));
    assert.deepEqual(boot.entries(), []);
    const script = boot.dom.window.document.createElement("script");
    script.type = "module";
    script.src = "/assets/private-name.js";
    boot.dom.window.document.body.appendChild(script);
    script.dispatchEvent(new boot.dom.window.Event("error"));
    boot.run(8000);
    assert.equal(boot.entries().length, 1);
    assert.equal(boot.entries()[0].kind, "ChunkLoadError");
    assert.equal(boot.entries()[0].location, "");
  } finally { boot.dom.window.close(); }
});

test("early rejections are captured and benign browser/network events are skipped", () => {
  const boot = createBoot();
  try {
    for (const message of ["ResizeObserver loop limit exceeded", "Failed to fetch"]) {
      boot.dom.window.dispatchEvent(new boot.dom.window.ErrorEvent("error", { message }));
      const event = new boot.dom.window.Event("unhandledrejection") as Event & { reason: unknown };
      event.reason = new boot.dom.window.TypeError(message);
      boot.dom.window.dispatchEvent(event);
    }
    boot.run(0);
    assert.deepEqual(boot.entries(), []);
    const error = new boot.dom.window.ReferenceError("private rejection");
    error.stack = "ReferenceError: private rejection\n    at run (tauri://localhost/assets/private.js:7:8)";
    const event = new boot.dom.window.Event("unhandledrejection") as Event & { reason: unknown };
    event.reason = error;
    boot.dom.window.dispatchEvent(event);
    boot.run(0);
    assert.equal(boot.entries().length, 1);
    assert.equal(boot.entries()[0].kind, "ReferenceError");
    assert.equal(boot.entries()[0].location, "7:8");
  } finally { boot.dom.window.close(); }
});

test("watchdog leaves events received by the installed crash handler to that capture path", () => {
  const boot = createBoot();
  try {
    boot.dom.window.document.documentElement.dataset.crashHandlersInstalled = "1";
    boot.dom.window.dispatchEvent(new boot.dom.window.ErrorEvent("error", { message: "handled crash" }));
    boot.run(0);
    boot.run(8000);
    assert.deepEqual(boot.entries(), []);
    assert.equal(boot.dom.window.document.querySelector(".boot-failure-reason")?.textContent, "handled crash");
  } finally { boot.dom.window.close(); }
});

test("live boot capture delegates once to the journal event without a second persistence write", () => {
  let captured = 0;
  const boot = createBoot(window => {
    window.addEventListener("vand:record-boot-bug", (event: Event) => {
      const entry = (event as CustomEvent).detail;
      assert.equal(entry.source, "boot");
      assert.equal(entry.kind, "BootTimeout");
      assert.deepEqual(Object.keys(entry).sort(), ["count", "firstAt", "kind", "lastAt", "location", "platform", "source", "version"]);
      captured++;
      event.preventDefault();
    });
  });
  try {
    boot.run(8000);
    boot.dom.window.__ccguiShowBootFailure("local reason");
    assert.equal(captured, 1);
    assert.deepEqual(boot.entries(), []);
  } finally { boot.dom.window.close(); }
});

test("watchdog sanitizes retained history, merges occurrences and removes expired records", () => {
  const recent = new Date(Date.now() - 10000).toISOString();
  const expired = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
  const row = {
    source: "boot", kind: "BootTimeout", location: "", version: "1.0.0", platform: "other",
    count: 2, firstAt: recent, lastAt: recent,
  };
  const boot = createBoot(window => {
    Object.defineProperty(window.navigator, "platform", { value: "", configurable: true });
    window.localStorage.setItem(JOURNAL_KEY, JSON.stringify([
      { ...row, message: "private", stack: "code", userAgent: "UA" },
      { ...row, kind: "Error", lastAt: expired, firstAt: expired },
      { ...row, location: "/private/file.js:1:2" },
    ]));
  });
  try {
    boot.run(8000);
    assert.equal(boot.entries().length, 1);
    assert.equal(boot.entries()[0].count, 3);
    assert.equal(boot.entries()[0].firstAt, recent);
    assert.deepEqual(Object.keys(boot.entries()[0]).sort(), ["count", "firstAt", "kind", "lastAt", "location", "platform", "source", "version"]);
    assert.ok(!boot.dom.window.localStorage.getItem(JOURNAL_KEY)!.includes("private"));
  } finally { boot.dom.window.close(); }
});

test("watchdog keeps at most 100 safe rows and rejects an unsafe cached version", () => {
  const time = new Date(Date.now() - 10000).toISOString();
  const boot = createBoot(window => {
    window.localStorage.setItem("vand:bug-version", "1.2.3-private");
    window.localStorage.setItem(JOURNAL_KEY, JSON.stringify(Array.from({ length: 120 }, (_, index) => ({
      source: "error", kind: "Error", location: `${index}:0`, version: "1.0.0", platform: "other",
      count: 1, firstAt: time, lastAt: time,
    }))));
  });
  try {
    boot.run(8000);
    assert.equal(boot.entries().length, 100);
    assert.equal(boot.entries()[0].version, "0.0.0");
  } finally { boot.dom.window.close(); }
});

test("recursive storage errors leave the local boot panel usable", () => {
  let writes = 0;
  const boot = createBoot(window => {
    window.Storage.prototype.setItem = () => {
      writes++;
      window.dispatchEvent(new window.ErrorEvent("error", { message: "recursive storage error" }));
      throw new Error("quota denied");
    };
  });
  try {
    assert.doesNotThrow(() => boot.run(8000));
    boot.run(0);
    assert.equal(writes, 1);
    assert.equal(boot.dom.window.document.querySelector("h1")?.textContent, "V& Code 启动失败");
  } finally { boot.dom.window.close(); }
});
