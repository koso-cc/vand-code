import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import type { EditorView } from "@codemirror/view";
import { create } from "zustand";
import { useMentionIndexStore } from "@/components/application/ai-chat/mention-files";
import { resolveShortcut, shortcutActions } from "@/features/shortcuts/actions";
import { matchesShortcutForPlatform } from "@/features/shortcuts/shortcuts";
import { useShortcutsStore } from "@/features/shortcuts/store";
import { readStoredJson, writeStored } from "@/lib/storage";
import { COMPLETION_PEER_TEXT_LIMIT, findCompletionSuffix, type CompletionSample } from "./editor-completion";
import { isMarkdownFile } from "./editor-view-mode";
import { workspaceRelativePrefix } from "./file-search";
import { fileName, useFilesStore } from "./store";

const PREFERENCE_KEY = "vand-code.editorInlineCompletion";
const PEER_TAB_LIMIT = 32;
const PEER_SAMPLE_LIMIT = 6;
const drafts = new Map<string, () => string>();

export const useEditorCompletionPreference = create<{ enabled: boolean; toggle: () => void }>((set, get) => ({
  enabled: readStoredJson(PREFERENCE_KEY, (value) => typeof value === "boolean" ? value : null) ?? true,
  toggle() {
    const enabled = !get().enabled;
    writeStored(PREFERENCE_KEY, String(enabled));
    set({ enabled });
  },
}));

export function registerCompletionDraft(path: string, read: () => string) {
  drafts.set(path, read);
  return () => { if (drafts.get(path) === read) drafts.delete(path); };
}

export function hasAppCompletionShortcut(event: KeyboardEvent): boolean {
  const { values } = useShortcutsStore.getState();
  return shortcutActions.some((action) =>
    !action.editableGuard && matchesShortcutForPlatform(event, resolveShortcut(action, values)),
  );
}

function isWithinWorkspace(root: string, path: string): boolean {
  const windows = /^[a-z]:[\\/]|^[\\/]{2}/i.test(root);
  const base = windows ? root.toLowerCase() : root;
  const target = windows ? path.toLowerCase() : path;
  const relative = base === "/" && target.startsWith("/")
    ? target.slice(1)
    : workspaceRelativePrefix(base, target);
  return !!relative && relative.split("/").every((segment) => segment && segment !== ".." && segment !== ".");
}

function* peerSamples(root: string, path: string): Iterable<CompletionSample> {
  const { openFiles, fileStates } = useFilesStore.getState();
  let sampled = 0;
  const low = Math.max(0, openFiles.length - PEER_TAB_LIMIT);
  for (let i = openFiles.length - 1; i >= low && sampled < PEER_SAMPLE_LIMIT; i -= 1) {
    const peer = openFiles[i];
    if (peer === path || !isWithinWorkspace(root, peer)) continue;
    const entry = fileStates[peer];
    const content = entry?.content;
    if (!entry || entry.session || entry.loading || entry.error || content?.kind !== "text" ||
      content.truncated || content.readOnly || content.decodeError) continue;
    const name = entry.name ?? fileName(peer);
    if (isMarkdownFile(name) || !LanguageDescription.matchFilename(languages, name)) continue;
    const text = drafts.get(peer)?.() ?? content.text;
    if (!text) continue;
    sampled += 1;
    yield { text: text.slice(0, COMPLETION_PEER_TEXT_LIMIT), truncated: text.length > COMPLETION_PEER_TEXT_LIMIT };
  }
}

export function resolveEditorCompletion(view: EditorView, path: string, workspace: string): string | null {
  const root = workspace && isWithinWorkspace(workspace, path) ? workspace : "";
  return findCompletionSuffix(
    view.state.doc,
    view.state.selection.main.head,
    () => root ? peerSamples(root, path) : [],
    () => root ? useMentionIndexStore.getState().byRoot[root]?.entries : undefined,
  );
}
