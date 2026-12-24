import { listenTerminalOutput } from "@/lib/events";
import { TerminalDiagnostics } from "./diagnostics";

/**
 * Backend PTY sessions outlive their xterm view (dock collapse and tab
 * switches remount the view). Output accumulates here in between so nothing
 * is lost; a (re)mounting view replays the backlog. Module-level on purpose:
 * these mutate at PTY frequency and must never go through React state.
 */
const MAX_BUFFER_CHARS = 200_000;

const buffers = new Map<string, string>();
const writers = new Map<string, (data: string) => void>();
const openSessions = new Set<string>();
const diagnosticsBySession = new Map<string, TerminalDiagnostics>();
let listening = false;

/** One global `terminal://output` subscription; idempotent. */
export function ensureTerminalOutputListener(): void {
  if (listening) return;
  listening = true;
  void listenTerminalOutput((chunks) => {
    let changed: Set<TerminalDiagnostics> | undefined;
    for (const { id, data } of chunks) {
      const next = (buffers.get(id) ?? "") + data;
      buffers.set(
        id,
        next.length > MAX_BUFFER_CHARS ? next.slice(next.length - MAX_BUFFER_CHARS) : next,
      );
      writers.get(id)?.(data);
      const diagnostics = diagnosticsBySession.get(id);
      if (diagnostics?.append(data)) (changed ??= new Set()).add(diagnostics);
    }
    for (const diagnostics of changed ?? []) diagnostics.publish();
  });
}

/** Collection starts with the tab, even if its xterm has not mounted yet. */
export function registerTerminalDiagnostics(id: string, workspace: string): void {
  diagnosticsBySession.set(id, new TerminalDiagnostics(workspace));
}

export function terminalDiagnostics(id: string | undefined): TerminalDiagnostics | undefined {
  return id ? diagnosticsBySession.get(id) : undefined;
}

/** Buffered output for replay on view (re)mount. */
export function terminalBacklog(id: string): string {
  return buffers.get(id) ?? "";
}

/** Drop all frontend state for a session (tab closed / workspace removed). */
export function clearTerminalSessionState(id: string): void {
  const diagnostics = diagnosticsBySession.get(id);
  diagnosticsBySession.delete(id);
  diagnostics?.clear();
  buffers.delete(id);
  writers.delete(id);
  openSessions.delete(id);
}

/** Register the live xterm writer for a session; `null` unregisters. */
export function setTerminalWriter(id: string, writer: ((data: string) => void) | null): void {
  if (writer) writers.set(id, writer);
  else writers.delete(id);
}

export function markTerminalOpened(id: string): void {
  openSessions.add(id);
}

export function markTerminalClosed(id: string): void {
  diagnosticsBySession.get(id)?.resetStream();
  openSessions.delete(id);
}

/** Whether the backend confirmed a live PTY for this id. */
export function hasTerminalSession(id: string): boolean {
  return openSessions.has(id);
}
