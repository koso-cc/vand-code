import { APP_VERSION } from "@/version/app-version";

export type BugEntry = {
  source: "render" | "error" | "unhandledrejection" | "boot" | "engine" | "native";
  kind: string;
  location: string;
  version: string;
  platform: "windows" | "macos" | "linux" | "other";
  count: number;
  firstAt: string;
  lastAt: string;
};

// Keep the standalone boot watchdog's schema and bounds in sync.
const STORAGE_KEY = "vand:bug-journal";
const VERSION_KEY = "vand:bug-version";
const BOOT_EVENT = "vand:record-boot-bug";
const MAX_ENTRIES = 100;
const MAX_STORAGE_LENGTH = 100_000;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const BURST_MS = 2000;
const MAX_COUNT = 1_000_000_000;
const SOURCES = new Set(["render", "error", "unhandledrejection", "boot", "engine", "native"]);
const PLATFORMS = new Set(["windows", "macos", "linux", "other"]);
const KINDS = new Set([
  "Error", "TypeError", "ReferenceError", "RangeError", "SyntaxError", "URIError", "EvalError",
  "ChunkLoadError", "BootTimeout", "EngineError", "NativePanic",
]);
// Require the absolute end, including rejection of trailing line terminators.
const VERSION = /^\d+\.\d+\.\d+(?![\s\S])/;
const LOCATION = /^(?:|\d{1,8}:\d{1,8}|[a-f0-9]{8,16})(?![\s\S])/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

let entries: readonly BugEntry[] = Object.freeze([]);
let serialized = "[]";
let pendingWrite = false;
let busy = false;
let versionCached = false;
const bursts = new Map<string, number>();
const listeners = new Set<() => void>();
const newListeners = new Set<(entry: BugEntry) => void>();

function identity(entry: Pick<BugEntry, "source" | "kind" | "location" | "version" | "platform">): string {
  return [entry.source, entry.kind, entry.location, entry.version, entry.platform].join("|");
}

function validTime(value: unknown): value is string {
  return typeof value === "string" && ISO_TIME.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function sanitize(value: unknown, now = Date.now()): BugEntry[] {
  if (!Array.isArray(value)) return [];
  const merged = new Map<string, BugEntry>();
  for (const candidate of value) {
    if (!candidate || typeof candidate !== "object") continue;
    let row: BugEntry;
    try {
      const { source, kind, location, version, platform, count, firstAt, lastAt } = candidate;
      row = { source, kind, location, version, platform, count, firstAt, lastAt };
    } catch {
      continue;
    }
    if (!SOURCES.has(row.source) || !KINDS.has(row.kind) ||
        typeof row.location !== "string" || !LOCATION.test(row.location) ||
        typeof row.version !== "string" || !VERSION.test(row.version) || !PLATFORMS.has(row.platform) ||
        typeof row.count !== "number" || !Number.isSafeInteger(row.count) ||
        row.count < 1 || row.count > MAX_COUNT ||
        !validTime(row.firstAt) || !validTime(row.lastAt) || row.firstAt > row.lastAt ||
        Date.parse(row.lastAt) > now || Date.parse(row.lastAt) <= now - MAX_AGE_MS) continue;
    // Reconstruct every row so saved data cannot introduce additional fields.
    const entry: BugEntry = {
      source: row.source, kind: row.kind, location: row.location, version: row.version,
      platform: row.platform, count: row.count, firstAt: row.firstAt, lastAt: row.lastAt,
    };
    const key = identity(entry);
    const previous = merged.get(key);
    if (previous) {
      entry.count = Math.min(MAX_COUNT, previous.count + entry.count);
      entry.firstAt = previous.firstAt < entry.firstAt ? previous.firstAt : entry.firstAt;
      entry.lastAt = previous.lastAt > entry.lastAt ? previous.lastAt : entry.lastAt;
    }
    merged.set(key, entry);
  }
  const bounded = [...merged.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, MAX_ENTRIES);
  while (JSON.stringify(bounded).length > MAX_STORAGE_LENGTH) bounded.pop();
  return bounded;
}

export { sanitize as sanitizeBugEntries };

function replace(next: BugEntry[]): boolean {
  const text = JSON.stringify(next);
  if (text === serialized) return false;
  entries = Object.freeze(next.map(entry => Object.freeze(entry)));
  serialized = text;
  return true;
}

function persist(clear = false): void {
  pendingWrite = true;
  try {
    if (clear) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, serialized);
    pendingWrite = false;
  } catch {
    // Memory stays authoritative until a later write succeeds. Reporting
    // storage failures here would recursively enter the crash handler.
  }
}

function refresh(now: number): boolean {
  if (!versionCached) {
    versionCached = true;
    try {
      localStorage.setItem(VERSION_KEY, VERSION.test(APP_VERSION) ? APP_VERSION : "0.0.0");
    } catch { /* The journal remains available in memory. */ }
  }
  let next: unknown = entries;
  let scrub = false;
  if (!pendingWrite) {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw !== serialized && !(raw === null && entries.length === 0)) {
        scrub = raw !== null;
        next = [];
        if (raw && raw.length <= MAX_STORAGE_LENGTH) {
          try { next = JSON.parse(raw); } catch { /* Scrub malformed saved data. */ }
        }
      }
    } catch {
      // Storage access can be blocked even after earlier successful reads.
    }
  }
  const changed = replace(sanitize(next, now));
  if (changed || scrub) persist();
  return changed;
}

function notify(): void {
  for (const listener of listeners) {
    try { listener(); } catch { /* A subscriber cannot recursively crash capture. */ }
  }
}

function onStorageChange(event: StorageEvent): void {
  if (event.key !== null && event.key !== STORAGE_KEY) return;
  if (busy) return;
  busy = true;
  try {
    if (refresh(Date.now())) notify();
  } finally { busy = false; }
}

function onBootBug(event: Event): void {
  if (busy) {
    event.preventDefault();
    return;
  }
  busy = true;
  try {
    const now = Date.now();
    const [entry] = sanitize([(event as CustomEvent<unknown>).detail], now);
    if (!entry || entry.source !== "boot" || entry.count !== 1) return;
    event.preventDefault();
    refresh(now);
    entry.version = VERSION.test(APP_VERSION) ? APP_VERSION : "0.0.0";
    append(entry, now);
  } finally { busy = false; }
}

function listen(): () => void {
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorageChange);
    window.addEventListener(BOOT_EVENT, onBootBug);
  }
  return () => {
    if (typeof window !== "undefined" && listeners.size === 0 && newListeners.size === 0) {
      window.removeEventListener("storage", onStorageChange);
      window.removeEventListener(BOOT_EVENT, onBootBug);
    }
  };
}

/** Stable, newest-first snapshot. Hydration and expiry never emit new bugs. */
export function getBugEntries(): readonly BugEntry[] {
  if (busy) return entries;
  busy = true;
  try { refresh(Date.now()); } finally { busy = false; }
  return entries;
}

export function subscribeBugs(fn: () => void): () => void {
  getBugEntries();
  listeners.add(fn);
  const stop = listen();
  return () => { listeners.delete(fn); stop(); };
}

/** One event for each accepted occurrence, including a merged count increment. */
export function subscribeNewBugs(cb: (entry: BugEntry) => void): () => void {
  getBugEntries();
  newListeners.add(cb);
  const stop = listen();
  return () => { newListeners.delete(cb); stop(); };
}

export function clearBugEntries(): void {
  if (busy) return;
  busy = true;
  try {
    const changed = replace([]);
    bursts.clear();
    persist(true);
    if (changed) notify();
  } finally { busy = false; }
}

function textField(error: unknown, key: string): string {
  try {
    const value = error != null ? (error as Record<string, unknown>)[key] : undefined;
    return typeof value === "string" ? value.slice(0, 16_384) : "";
  } catch { return ""; }
}

function errorKind(error: unknown, source: BugEntry["source"]): string {
  if (source === "engine") return "EngineError";
  if (source === "native") return "NativePanic";
  const name = textField(error, "name");
  if (KINDS.has(name)) return name;
  const header = textField(error, "stack").split("\n", 1)[0];
  const candidate = header.split(":", 1)[0];
  return KINDS.has(candidate) ? candidate : "Error";
}

function errorLocation(error: unknown): string {
  let stack = textField(error, "stack");
  const message = textField(error, "message");
  const messageAt = message ? stack.indexOf(message) : -1;
  if (messageAt >= 0 && !stack.slice(0, messageAt).includes("\n")) {
    stack = stack.slice(messageAt + message.length);
  }
  for (const frame of stack.split("\n")) {
    // Only stack frames supply locations. Error messages are never scanned.
    if (!/^\s*(?:at\s+|[^\s@]*@|(?:https?|tauri|asset|file):\/\/)/.test(frame)) continue;
    const match = /[^\s()]+\.[cm]?[jt]sx?:(\d{1,8}):(\d{1,8})\)?\s*$/.exec(frame);
    if (match) return `${Number(match[1])}:${Number(match[2])}`;
  }
  return "";
}

function currentPlatform(): BugEntry["platform"] {
  try {
    const platform = navigator.platform;
    if (/^win/i.test(platform)) return "windows";
    if (/^mac/i.test(platform)) return "macos";
    if (/^linux/i.test(platform)) return "linux";
  } catch { /* Non-browser callers use the safe fallback. */ }
  return "other";
}

function append(entry: BugEntry, now: number): boolean {
  const key = identity(entry);
  // React can publish one failure through a boundary and a window event.
  const burstKey = /^(?:render|error|unhandledrejection)$/.test(entry.source)
    ? key.slice(entry.source.length) : key;
  for (const [signature, time] of bursts) {
    if (now - time >= BURST_MS || now < time) bursts.delete(signature);
  }
  if (bursts.has(burstKey)) return false;
  bursts.set(burstKey, now);
  if (bursts.size > MAX_ENTRIES) bursts.delete(bursts.keys().next().value!);

  const previous = entries.find(item => identity(item) === key);
  if (previous) {
    if (previous.count >= MAX_COUNT) return false;
    entry.count = Math.min(MAX_COUNT, previous.count + 1);
    entry.firstAt = previous.firstAt;
  }
  replace(sanitize([entry, ...entries.filter(item => identity(item) !== key)], now));
  persist();
  notify();
  for (const listener of newListeners) {
    try { listener(entries[0]); } catch { /* Isolate optional incremental reporters. */ }
  }
  return true;
}

/** Retains only allowlisted summaries, never messages, paths, code or UA. */
export function recordBug(source: BugEntry["source"], error: unknown): void {
  if (busy || !SOURCES.has(source)) return;
  busy = true;
  try {
    const now = Date.now();
    const changed = refresh(now);
    const reportedVersion = textField(error, "appVersion");
    const entry: BugEntry = {
      source, kind: errorKind(error, source), location: errorLocation(error),
      version: VERSION.test(reportedVersion) ? reportedVersion : VERSION.test(APP_VERSION) ? APP_VERSION : "0.0.0",
      platform: currentPlatform(), count: 1,
      firstAt: new Date(now).toISOString(), lastAt: new Date(now).toISOString(),
    };
    if (!append(entry, now) && changed) notify();
  } finally { busy = false; }
}
