import { createContext, useCallback, useRef, type RefObject } from "react";
import type { SlashCommandEntry } from "@/lib/ipc";
import i18n from "@/lib/i18n";
import { useSlashCommandStore } from "@/components/application/ai-chat/slash-commands";
import { supportsWindowsVandOperations } from "../platform";
import "./toolbox.copy";

export const tools = ["context", "memory", "fork", "backup", "code", "review", "fix", "test", "live", "team", "tasks", "roles", "brief"] as const;
export type Tool = typeof tools[number];
export type Command = Tool | "tools";
const names: readonly Command[] = ["tools", ...tools];

export const toolGroups: readonly { key: "groupSession" | "groupCode" | "groupTeam"; items: readonly Tool[] }[] = [
  { key: "groupSession", items: ["context", "memory", "fork", "backup"] },
  { key: "groupCode", items: ["code", "review", "fix", "test", "live"] },
  { key: "groupTeam", items: ["team", "tasks", "roles", "brief"] },
];

export const ToolboxEnabled = createContext(false);
export type PanelRef = RefObject<(() => void) | null>;
export type ToolRef = RefObject<((name: Command) => void) | null>;

export function toolAvailable(name: Command): boolean {
  return (name !== "review" && name !== "live") || supportsWindowsVandOperations();
}

function shadowed(name: Command, entries?: SlashCommandEntry[]) {
  return entries?.some(row => row.name.replace(/^\//, "").toLowerCase() === name);
}

export function localCommand(value: string, entries?: SlashCommandEntry[]) {
  const input = value.trim().toLowerCase();
  return names.find(name => input === "/" + name && !shadowed(name, entries));
}

export function toolEntries(query: string, entries?: SlashCommandEntry[]): SlashCommandEntry[] {
  const q = query.trim().toLowerCase();
  // An exact catalog command has priority over a substring of a local description.
  if (names.some(name => name === q && shadowed(name, entries))) return [];
  return names.flatMap<SlashCommandEntry>(name => {
    const description = i18n.t("vandTools:" + name);
    return toolAvailable(name) && !shadowed(name, entries) && (name.includes(q) || description.toLowerCase().includes(q))
      ? [{ name, description, source: "app", kind: "app" }] : [];
  });
}

// Refs belong to one mounted conversation pane. No global event can open a
// second copy of the tools in another split or consume its draft.
export function useToolCommands(enabled: boolean, root: string, submit: (value: string) => void, setDraft: (value: string) => void) {
  const open = useRef<((name: Command) => void) | null>(null);
  const review = useRef<(() => void) | null>(null);
  const team = useRef<(() => void) | null>(null);
  const tasks = useRef<(() => void) | null>(null);
  const context = useRef<(() => void) | null>(null);
  const dispatch = useCallback((value: string) => {
    const name = enabled && localCommand(value, useSlashCommandStore.getState().byRoot[root]?.entries);
    if (!name) return submit(value);
    // Never enqueue a local command, including when attachments are present.
    if (!toolAvailable(name) || !open.current) return;
    setDraft("");
    open.current(name);
  }, [enabled, root, submit, setDraft]);
  return { open, review, team, tasks, context, dispatch };
}
