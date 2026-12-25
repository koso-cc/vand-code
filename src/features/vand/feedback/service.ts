import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { IS_MAC, IS_WINDOWS } from "@/lib/platform";
import { APP_VERSION } from "@/version/app-version";
import { getBugEntries, sanitizeBugEntries, subscribeBugs, subscribeNewBugs, type BugEntry } from "./journal";

type Context = { scope: string; session: string };
type Input = { category: "bug" | "suggestion" | "other"; message: string; diagnostic?: BugEntry };
type Pending = { id: string; entry: BugEntry };
const PREFERENCE = "vand.feedback.enabled.v1";
const QUEUE = "vand.feedback.pending.v1";
const CAPACITY = 40;
const listeners = new Set<() => void>();
let current: Context | undefined;
let pending: Pending[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let sending: Pending | undefined;
let failures = 0;
let previous: { body: string; id: string; session: string } | undefined;

export function subscribeConsent(callback: () => void) {
  listeners.add(callback);
  return () => { listeners.delete(callback); };
}

export function useFeedbackAccount() {
  return useSyncExternalStore(subscribeConsent, () => !!current);
}

function changed() {
  for (const fn of listeners) fn();
}

export function getConsent() {
  try {
    return !!current && localStorage.getItem(PREFERENCE) === current.scope;
  } catch {
    return false;
  }
}

function stopSending() {
  clearTimeout(timer);
  timer = undefined;
  pending = [];
  sending = undefined;
  failures = 0;
}

export function setConsent(value: boolean) {
  if (!current) return false;
  try {
    if (value && localStorage.getItem(PREFERENCE) === current.scope) return true;
    stopSending();
    localStorage.removeItem(PREFERENCE);
    localStorage.removeItem(QUEUE);
    if (value) {
      localStorage.setItem(PREFERENCE, current.scope);
      if (!getConsent()) throw new Error("storage");
    }
    changed();
    return true;
  } catch {
    changed();
    return false;
  }
}

function saveQueue() {
  if (!current || !getConsent()) return;
  try {
    if (pending.length) localStorage.setItem(QUEUE, JSON.stringify({ scope: current.scope, pending }));
    else localStorage.removeItem(QUEUE);
  } catch { /* The bounded in-memory queue remains usable. */ }
}

function wireDiagnostic(e: BugEntry) {
  return {
    source: e.source, kind: e.kind, location: e.location, count: Math.min(e.count, 1_000_000),
    first_at: e.firstAt, last_at: e.lastAt,
  };
}

function post(ctx: Context, id: string, category: Input["category"] | "automatic", message: string, entry?: BugEntry) {
  return invoke<number>("vand_submit_feedback", {
    session: ctx.session,
    feedback: {
      event_id: id, category, message,
      version: entry?.version ?? APP_VERSION,
      platform: entry?.platform ?? (IS_WINDOWS ? "windows" : IS_MAC ? "macos" : "other"),
      ...(entry ? { diagnostic: wireDiagnostic(entry) } : {}),
    },
  }).then((ticket) => {
    if (!Number.isSafeInteger(ticket) || ticket < 1) throw new Error("network");
    return ticket;
  });
}

export async function sendFeedback(input: Input) {
  const ctx = current;
  if (!ctx) throw new Error("auth");
  const message = input.message.trim();
  if (!message || Array.from(message).length > 2000 ||
      /sk-[\w-]{8,}|bearer\s+\S+|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[_-]?key|access[_-]?token|password)\s*[:=]\s*\S+/i.test(message)) {
    throw new Error("invalid");
  }
  // Reuse an id on ambiguous failures, including a lost acknowledgement.
  const body = JSON.stringify([input.category, message, input.diagnostic]);
  const id = previous?.body === body && previous.session === ctx.session ? previous.id : crypto.randomUUID();
  previous = { body, id, session: ctx.session };
  try {
    const ticket = await post(ctx, id, input.category, message, input.diagnostic);
    if (previous?.id === id) previous = undefined;
    return ticket;
  } catch (error) {
    throw new Error(error === "auth" || error === "invalid" || error === "limited" ? error : "network");
  }
}

function schedule(delay = 1200) {
  if (!timer && !sending && pending.length && getConsent()) timer = setTimeout(flush, delay);
}

async function flush() {
  timer = undefined;
  const ctx = current;
  const item = pending[0];
  if (!ctx || !item || sending || !getConsent()) return;
  sending = item;
  let delay = 3500;
  try {
    await post(ctx, item.id, "automatic", "", item.entry);
    if (sending !== item) return;
    pending.shift();
    failures = 0;
  } catch (error) {
    if (sending !== item) return;
    if (error === "invalid") pending.shift();
    else if (error === "auth") delay = 0;
    else delay = Math.min(300_000, 15_000 * 2 ** Math.min(5, failures++));
  } finally {
    if (sending === item) {
      sending = undefined;
      saveQueue();
      if (delay) schedule(delay);
    }
  }
}

function enqueue(e: BugEntry) {
  if (!getConsent()) return;
  // Count only this occurrence. Never send the local aggregate from before opt-in.
  const entry = { ...e, count: 1, firstAt: e.lastAt };
  const tail = pending.at(-1);
  // The head may have been received without an acknowledgement. Never mutate
  // an already attempted event while retrying it with the same id.
  if (tail && tail !== pending[0] && tail.entry.version === e.version &&
      tail.entry.platform === e.platform && tail.entry.source === e.source &&
      tail.entry.kind === e.kind && tail.entry.location === e.location) {
    tail.entry.count++;
    tail.entry.lastAt = e.lastAt;
  } else {
    if (pending.length >= CAPACITY) pending.splice(1, 1);
    pending.push({ id: crypto.randomUUID(), entry });
  }
  saveQueue();
  schedule();
}

// Only the native shell knows the current authorization. An opaque scope
// separates approvals across accounts. Never infer consent from crash history.
export function connectFeedback() {
  let active = true;
  let bound: Context | undefined;
  let removeNew: (() => void) | undefined;
  let removeClear: (() => void) | undefined;
  void invoke<Context>("vand_feedback_context").then((ctx) => {
    if (!active || !ctx?.scope || !ctx.session) return;
    bound = current = ctx;
    if (getConsent()) {
      try {
        const raw = localStorage.getItem(QUEUE);
        const cache = raw && raw.length <= 100_000 ? JSON.parse(raw) : null;
        const now = Date.now();
        if (cache?.scope === ctx.scope && Array.isArray(cache.pending)) {
          pending = cache.pending.slice(0, CAPACITY).flatMap((item: Pending) => {
            if (typeof item?.id !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(item.id)) return [];
            const [entry] = sanitizeBugEntries([item.entry], now);
            return entry ? [{ id: item.id, entry }] : [];
          });
        }
      } catch { /* Discard malformed queue metadata. */ }
      saveQueue();
      schedule();
    }
    removeNew = subscribeNewBugs(enqueue);
    removeClear = subscribeBugs(() => {
      if (!getBugEntries().length) { stopSending(); saveQueue(); }
    });
    changed();
  }).catch(() => { /* Feedback stays offline if there is no native session. */ });
  return () => {
    active = false;
    removeNew?.();
    removeClear?.();
    if (bound && current === bound) {
      stopSending();
      previous = current = undefined;
      changed();
    }
  };
}
