import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/base/buttons/button";
import { sessionKey, useChatStore, type ChatStore } from "@/features/chat/store";
import { EMPTY_SESSION } from "@/features/chat/store/stream";
import { forkUnavailableReason } from "@/features/chat/fork";
import { resolveForkAnchors, type ForkAnchorTarget } from "@/features/chat/fork-anchors";
import { sha256Hex } from "@/lib/sha256";
import type { Message } from "@/lib/ipc";

export function completedTurns(messages: readonly Message[]) {
  const anchors = resolveForkAnchors(messages);
  const responses = new Map<ForkAnchorTarget, string>();
  for (const row of messages) {
    if (row.role !== "assistant" || row.live) continue;
    const anchor = anchors.get(row);
    if (anchor) responses.set(anchor, row.text.slice(0, 460));
  }
  return [...responses].reverse();
}

function blocked(state: ChatStore, key: string, sessionId: string | null) {
  const session = state.bySession[key];
  return forkUnavailableReason({
    engine: "codex",
    remote: !!sessionId && state.sessions.some(s => s.engine === "codex" && s.sessionId === sessionId && s.remote === true),
    live: !!(session?.loading || session?.streaming || session?.compaction || session?.deliveryUncertain ||
      session?.queue.length || state.streamingByKey[key]),
    pending: !!state.forkingByKey[key],
  });
}

export function HistoryPanel({ workspace, sessionId, onClose }: {
  workspace: string; sessionId: string | null; onClose: () => void;
}) {
  const { t } = useTranslation("vandTools");
  const key = sessionKey("codex", sessionId, workspace);
  const reason = useChatStore(s => blocked(s, key, sessionId));
  const messages = useChatStore(s => reason ? EMPTY_SESSION.messages : s.bySession[key]?.messages ?? EMPTY_SESSION.messages);
  const turns = useMemo(() => completedTurns(messages), [messages]);
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(20);
  const [selected, select] = useState<ForkAnchorTarget>();
  if (reason) return <p role="status">{reason === "remote" ? t("translation:chat.forkUnavailableRemote") : t("wait")}</p>;
  const needle = search.trim().toLowerCase();
  const filtered = needle ? turns.filter(([row]) => row.text.toLowerCase().includes(needle)) : turns;
  const shown = filtered.slice(0, limit);
  const current = shown.find(([row]) => row === selected);
  function branch() {
    const state = useChatStore.getState();
    if (!sessionId || !selected?.text.trim() || blocked(state, key, sessionId) ||
        state.bySession[key]?.messages !== messages || !current) return;
    void state.forkSession("codex", sessionId, workspace, {
      userTextSha256: sha256Hex(selected.text), seqHint: selected.seq, tailOccurrence: selected.tail,
    });
    onClose();
  }
  return <div className="space-y-3">
    <p className="text-text-secondary">{t("history")}</p>
    <input aria-label={t("filter")} className="vt-input" type="search" value={search} placeholder={t("filter")}
      onChange={e => { setSearch(e.target.value); setLimit(20); select(undefined); }} />
    <div className="max-h-64 space-y-1 overflow-y-auto">
      {!shown.length && <p role="status">{t("empty")}</p>}
      {shown.map(([row]) => <button key={row.seq} type="button" className="vt-turn"
        disabled={!row.text.trim()} aria-pressed={row === selected} onClick={() => select(row)}>
        <code>#{row.seq}</code><span className="truncate">{row.text.trim().slice(0, 180) || t("imageOnly")}</span>
      </button>)}
      {filtered.length > limit && <Button variant="ghost" size="small" onClick={() => setLimit(limit + 20)}>{t("more")}</Button>}
    </div>
    {current && <div className="rounded-lg bg-background-secondary-default p-3">
      <bdi className="line-clamp-2">{current[0].text.slice(0, 360)}</bdi>
      <p className="mt-1 line-clamp-3 text-text-secondary">{current[1]}</p>
    </div>}
    <div className="flex justify-end"><Button size="small" variant="primary" disabled={!current}
      onClick={branch}>{t("forkButton")}</Button></div>
  </div>;
}
