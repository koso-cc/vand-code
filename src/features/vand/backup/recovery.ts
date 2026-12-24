import { useEffect, useSyncExternalStore } from "react";
import { useChatStore } from "@/features/chat/store";
import { maxDraft, unsafeText } from "./transcript";

export type Checkpoint = { id: string; at: number; text: string };
const changed = "vand-draft-recovery";
const errors = new Map<string, "unavailable" | "skipped">();

export function recoveryKey(email: string, workspace: string) {
  return "vand.draftRecovery.v1." + JSON.stringify([email.trim().toLowerCase(), workspace]);
}

function notify(key: string, issue?: "unavailable" | "skipped") {
  if (issue && errors.size >= 32) errors.delete(errors.keys().next().value!);
  if (issue) errors.set(key, issue);
  else errors.delete(key);
  window.dispatchEvent(new Event(changed));
}

function subscribe(callback: () => void) {
  window.addEventListener(changed, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(changed, callback);
    window.removeEventListener("storage", callback);
  };
}

function snapshot(key: string) {
  try { return localStorage.getItem(key); }
  catch { return "unavailable"; }
}

function decode(raw: string | null): Checkpoint[] {
  if (raw === null) return [];
  const values = JSON.parse(raw);
  if (!Array.isArray(values) || values.length > 5 || !values.every(row =>
    row && typeof row.id === "string" && Number.isSafeInteger(row.at) &&
    typeof row.text === "string" && row.text.length <= maxDraft && !unsafeText(row.text))) {
    throw new Error("invalid");
  }
  return values;
}

export function useRecoveryState(key: string) {
  const raw = useSyncExternalStore(subscribe, () => snapshot(key));
  const issue = useSyncExternalStore(subscribe, () => errors.get(key));
  try { return { enabled: raw !== null, rows: decode(raw), issue }; }
  catch { return { enabled: true, rows: [], issue: "unavailable" as const }; }
}

export function toggleRecovery(key: string, on: boolean) {
  try {
    if (!on) localStorage.removeItem(key);
    else if (localStorage.getItem(key) === null) localStorage.setItem(key, "[]");
    notify(key);
  } catch { notify(key, "unavailable"); }
}

export function saveDraft(key: string, id: string, text: string) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return;
    const rows = decode(raw).filter(row => row.id !== id);
    const skip = text.length > maxDraft || unsafeText(text);
    if (!skip && text.trim()) rows.unshift({ id, text, at: Date.now() });
    localStorage.setItem(key, JSON.stringify(rows.slice(0, 5)));
    notify(key, skip ? "skipped" : undefined);
  } catch { notify(key, "unavailable"); }
}

// A new app run writes a new checkpoint even if the user types /backup
// in the same session after a crash. Keep native session IDs out of storage.
const ids = new Map<string, string>();
export function checkpointId(key: string, session: string) {
  const name = JSON.stringify([key, session]);
  const previous = ids.get(name);
  if (previous) return previous;
  const id = crypto.randomUUID();
  if (ids.size >= 256) ids.delete(ids.keys().next().value!);
  ids.set(name, id);
  return id;
}

// A blank composer on restart must not erase the previous checkpoint.
// Subscribe to edits only, including clearing after a send.
export function useDraftRecovery(key: string, id: string) {
  const enabled = useSyncExternalStore(subscribe, () => {
    const raw = snapshot(key);
    return raw !== null && raw !== "unavailable";
  });
  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;
    let pending: string | undefined;
    function flush() {
      window.clearTimeout(timer);
      if (pending !== undefined) saveDraft(key, checkpointId(key, id), pending);
      pending = undefined;
    }
    const unsubscribe = useChatStore.subscribe((state, previous) => {
      const text = state.drafts[id];
      if (text === previous.drafts[id]) return;
      pending = text ?? "";
      window.clearTimeout(timer);
      if (!pending) flush();
      else timer = window.setTimeout(flush, 600);
    });
    window.addEventListener("pagehide", flush);
    return () => {
      unsubscribe();
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [enabled, key, id]);
}
