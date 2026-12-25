/**
 * Boot watchdog — the first of the app's three crash-defence layers.
 *
 * Runs as a classic script from index.html BEFORE the module bundle, so it
 * still executes when the bundle fails to load or throws before React mounts.
 * If the app hasn't marked itself mounted within BOOT_TIMEOUT_MS, it replaces
 * the splash with a failure panel that names the reason (read from the same
 * `ccgui:last-crash` record src/lib/crash.ts writes) and offers a reload.
 *
 * Kept as a standalone file (not inline) because the packaged CSP is
 * `script-src 'self'` with no 'unsafe-inline'.
 */
(function () {
  var BOOT_TIMEOUT_MS = 8000;
  var LAST_CRASH_KEY = "ccgui:last-crash";
  var JOURNAL_KEY = "vand:bug-journal";
  var VERSION_KEY = "vand:bug-version";
  var MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
  var MAX_COUNT = 1000000000;
  var recording = false;
  var failureSeen = false;
  var kinds = ["Error", "TypeError", "ReferenceError", "RangeError", "SyntaxError", "URIError", "EvalError",
    "ChunkLoadError", "BootTimeout", "EngineError", "NativePanic"];
  var benignPrefixes = [
    "ResizeObserver loop completed with undelivered notifications", "ResizeObserver loop limit exceeded",
    "Script error", "error sending request for url", "Load failed", "Failed to fetch",
    "NetworkError when attempting to fetch resource",
  ];

  function field(value, key) {
    try {
      return value && typeof value[key] === "string" ? value[key].slice(0, 16384) : "";
    } catch (error) {
      return "";
    }
  }

  function messageOf(value) {
    return typeof value === "string" ? value : field(value, "message");
  }

  function isBenign(value) {
    var message = messageOf(value);
    return benignPrefixes.some(function (prefix) { return message.indexOf(prefix) === 0; });
  }

  function safeLocation(value, event) {
    var stack = field(value, "stack");
    var message = field(value, "message");
    var messageAt = message ? stack.indexOf(message) : -1;
    if (messageAt >= 0 && stack.slice(0, messageAt).indexOf("\n") < 0) {
      stack = stack.slice(messageAt + message.length);
    }
    var frames = stack.split("\n");
    for (var i = 0; i < frames.length; i++) {
      if (!/^\s*(?:at\s+|[^\s@]*@|(?:https?|tauri|asset|file):\/\/)/.test(frames[i])) continue;
      var match = /[^\s()]+\.[cm]?[jt]sx?:(\d{1,8}):(\d{1,8})\)?\s*$/.exec(frames[i]);
      if (match) return Number(match[1]) + ":" + Number(match[2]);
    }
    if (event && Number.isInteger(event.lineno) && Number.isInteger(event.colno) &&
        event.lineno >= 0 && event.lineno <= 99999999 && event.colno >= 0 && event.colno <= 99999999) {
      return event.lineno + ":" + event.colno;
    }
    return "";
  }

  function validTime(value) {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
      Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
  }

  function identity(entry) {
    return [entry.source, entry.kind, entry.location, entry.version, entry.platform].join("|");
  }

  // This classic script must persist even when the module bundle never loads.
  // Rebuild saved rows field-by-field to discard any untrusted extra content.
  function safeEntries(value, now) {
    if (!Array.isArray(value)) return [];
    var merged = new Map();
    value.forEach(function (row) {
      if (!row || typeof row !== "object" ||
          ["render", "error", "unhandledrejection", "boot", "engine", "native"].indexOf(row.source) < 0 ||
          kinds.indexOf(row.kind) < 0 || typeof row.location !== "string" ||
          !/^(?:|\d{1,8}:\d{1,8}|[a-f0-9]{8,16})(?![\s\S])/.test(row.location) ||
          typeof row.version !== "string" || !/^\d+\.\d+\.\d+(?![\s\S])/.test(row.version) ||
          ["windows", "macos", "linux", "other"].indexOf(row.platform) < 0 ||
          !Number.isSafeInteger(row.count) || row.count < 1 || row.count > MAX_COUNT ||
          !validTime(row.firstAt) || !validTime(row.lastAt) || row.firstAt > row.lastAt ||
          Date.parse(row.lastAt) > now || Date.parse(row.lastAt) <= now - MAX_AGE_MS) return;
      var entry = {
        source: row.source, kind: row.kind, location: row.location, version: row.version,
        platform: row.platform, count: row.count, firstAt: row.firstAt, lastAt: row.lastAt,
      };
      var key = identity(entry);
      var previous = merged.get(key);
      if (previous) {
        entry.count = Math.min(MAX_COUNT, previous.count + entry.count);
        entry.firstAt = previous.firstAt < entry.firstAt ? previous.firstAt : entry.firstAt;
        entry.lastAt = previous.lastAt > entry.lastAt ? previous.lastAt : entry.lastAt;
      }
      merged.set(key, entry);
    });
    var bounded = Array.from(merged.values()).sort(function (a, b) { return b.lastAt.localeCompare(a.lastAt); }).slice(0, 100);
    while (JSON.stringify(bounded).length > 100000) bounded.pop();
    return bounded;
  }

  function recordBoot(kind, value, event) {
    if (recording || failureSeen) return;
    recording = true;
    failureSeen = true;
    try {
      var now = Date.now();
      var version = "0.0.0";
      try {
        var cached = localStorage.getItem(VERSION_KEY);
        if (cached && cached.length <= 16384 && /^\d+\.\d+\.\d+(?![\s\S])/.test(cached)) version = cached;
      } catch (error) { /* A restricted webview still gets the failure panel. */ }
      var platform = "other";
      var hostPlatform = field(navigator, "platform");
      if (/^win/i.test(hostPlatform)) platform = "windows";
      else if (/^mac/i.test(hostPlatform)) platform = "macos";
      else if (/^linux/i.test(hostPlatform)) platform = "linux";
      var entry = {
        source: "boot", kind: kinds.indexOf(kind) >= 0 ? kind : "Error",
        location: safeLocation(value, event), version: version, platform: platform,
        count: 1, firstAt: new Date(now).toISOString(), lastAt: new Date(now).toISOString(),
      };
      // A live journal consumes the event synchronously and emits its normal
      // incremental notification. With no bundle, persist the same schema here.
      var capture = new CustomEvent("vand:record-boot-bug", { detail: entry, cancelable: true });
      if (!window.dispatchEvent(capture)) return;
      var saved = [];
      try {
        var raw = localStorage.getItem(JOURNAL_KEY);
        if (raw && raw.length <= 100000) saved = safeEntries(JSON.parse(raw), now);
      } catch (error) { /* A damaged journal starts a fresh safe history. */ }
      var key = identity(entry);
      var previous = saved.find(function (row) { return identity(row) === key; });
      if (previous) {
        entry.count = Math.min(MAX_COUNT, previous.count + 1);
        entry.firstAt = previous.firstAt;
      }
      saved = [entry].concat(saved.filter(function (row) { return identity(row) !== key; })).slice(0, 100);
      localStorage.setItem(JOURNAL_KEY, JSON.stringify(safeEntries(saved, now)));
    } catch (error) {
      // Never turn storage failure into a global error or another boot record.
    } finally {
      recording = false;
    }
  }

  function kindOf(value) {
    var name = field(value, "name");
    return kinds.indexOf(name) >= 0 ? name : "Error";
  }

  // This classic script must work even if the React/i18next bundle fails.
  // Use the same startup cache as src/lib/i18n.ts without loading that bundle.
  var language = "zh";
  try {
    var stored = localStorage.getItem("ccgui-next.language");
    if (stored === "en" || stored === "ko") language = stored;
  } catch (error) {
    // Storage can be unavailable in restricted webviews; keep the default.
  }
  var bootMessages = {
    zh: ["正在启动 V& Code…", "V& Code 启动失败", "可以重新加载应用再试一次。", "重新加载"],
    en: ["Starting V& Code…", "Failed to start V& Code", "Reload the app to try again.", "Reload"],
    ko: ["V& Code 시작 중…", "V& Code를 시작하지 못했습니다", "앱을 다시 불러와 재시도하세요.", "다시 불러오기"],
  };
  var messages = bootMessages[language];
  document.documentElement.lang = language === "zh" ? "zh-CN" : language;
  var splashLabel = document.querySelector("#boot-splash span");
  if (splashLabel) splashLabel.textContent = messages[0];

  function lastCrashReason() {
    try {
      var raw = localStorage.getItem(LAST_CRASH_KEY);
      if (!raw) return "";
      var report = JSON.parse(raw);
      if (!report || !report.message) return "";
      return (report.source ? "[" + report.source + "] " : "") + report.message;
    } catch (error) {
      return "";
    }
  }

  function showBootFailure(reason) {
    var root = document.getElementById("root");
    if (!root || document.documentElement.dataset.appMounted === "1") return;

    var panel = document.createElement("div");
    panel.className = "boot-failure";

    var title = document.createElement("h1");
    title.textContent = messages[1];
    panel.appendChild(title);

    if (reason) {
      var reasonEl = document.createElement("p");
      reasonEl.className = "boot-failure-reason";
      reasonEl.textContent = reason;
      panel.appendChild(reasonEl);
    }

    var hint = document.createElement("p");
    hint.className = "boot-failure-hint";
    hint.textContent = messages[2];
    panel.appendChild(hint);

    var button = document.createElement("button");
    button.type = "button";
    button.textContent = messages[3];
    button.addEventListener("click", function () {
      location.reload();
    });
    panel.appendChild(button);

    root.textContent = "";
    root.appendChild(panel);
  }

  window.__ccguiShowBootFailure = function (reason) {
    if (document.documentElement.dataset.appMounted === "1") return;
    recordBoot("Error", null, null);
    showBootFailure(reason);
  };

  // Catch errors thrown before the module bundle (or the React boundary) is
  // up; defer one tick so a crash handler that reports synchronously wins.
  window.addEventListener("error", function (event) {
    if (recording || document.documentElement.dataset.appMounted === "1") return;
    var target = event.target;
    if (target && target.tagName === "SCRIPT" && !event.error && !event.message) {
      recordBoot("ChunkLoadError", null, null);
      showBootFailure(lastCrashReason());
      return;
    }
    if (!event.error && !event.message) return;
    if (isBenign(event.error || event.message)) return;
    var handled = document.documentElement.dataset.crashHandlersInstalled === "1";
    window.setTimeout(function () {
      if (document.documentElement.dataset.appMounted !== "1") {
        if (handled) failureSeen = true;
        else recordBoot(kindOf(event.error), event.error, event);
        showBootFailure(event.message || lastCrashReason());
      }
    }, 0);
  }, true);

  window.addEventListener("unhandledrejection", function (event) {
    if (recording || document.documentElement.dataset.appMounted === "1" || isBenign(event.reason)) return;
    var handled = document.documentElement.dataset.crashHandlersInstalled === "1";
    window.setTimeout(function () {
      if (document.documentElement.dataset.appMounted === "1") return;
      if (handled) failureSeen = true;
      else recordBoot(kindOf(event.reason), event.reason, null);
      showBootFailure(messageOf(event.reason) || lastCrashReason());
    }, 0);
  });

  window.setTimeout(function () {
    if (document.documentElement.dataset.appMounted === "1" || failureSeen) return;
    recordBoot("BootTimeout", null, null);
    showBootFailure(lastCrashReason());
  }, BOOT_TIMEOUT_MS);
})();
