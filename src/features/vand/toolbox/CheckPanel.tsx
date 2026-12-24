import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/base/buttons/button";
import { sessionKey, useChatStore } from "@/features/chat/store";
import { diagnosis, lastFailure, MAX_EVIDENCE } from "./diagnostics";

export function CheckPanel({ workspace, sessionId, mode, onInsert }: {
  workspace: string; sessionId: string | null; mode: "fix" | "test"; onInsert: (text: string) => void;
}) {
  const { t } = useTranslation("vandTools");
  // One editable snapshot. Stream updates must never replace a user's edits.
  const [failure] = useState(() => lastFailure(useChatStore.getState().bySession[sessionKey("codex", sessionId, workspace)]?.messages ?? []));
  const [include, setInclude] = useState(mode === "fix");
  const [summary, setSummary] = useState(failure?.output ?? "");
  const data = include ? summary.trim() : "";
  const advice = t(diagnosis(data));
  const draft = [t(mode === "fix" ? "repair" : "verify"), data && advice, t("confirm"), data && t("data"), data].filter(Boolean).join("\n\n");
  const ready = mode === "test" || !!data;
  return <div className="space-y-3">
    {mode === "test" && failure?.output && <label className="flex items-center gap-2">
      <input type="checkbox" checked={include} onChange={e => setInclude(e.target.checked)} />
      {t("include")}
    </label>}
    {include && <>
      <p>{failure ? t("failure", { runner: failure.runner, seq: failure.seq, code: failure.code }) : t("manual")}</p>
      <label className="block">{t("evidence")}
        <textarea className="vt-input mt-1 font-mono" rows={5} maxLength={MAX_EVIDENCE} value={summary}
          onChange={e => setSummary(e.target.value)} />
      </label>
      {data && <p className="text-text-secondary">{advice}</p>}
    </>}
    {ready && <details open={mode === "test"} className="rounded-lg bg-background-secondary-default p-3">
      <summary className="cursor-pointer">{t("preview")}</summary>
      <p className="mt-2 max-h-52 select-text overflow-auto whitespace-pre-wrap">{draft}</p>
    </details>}
    <p className="text-caption-1-regular text-text-secondary">{t("private")}</p>
    <div className="flex justify-end gap-2">
      <Button size="small" variant="primary" disabled={!ready} onClick={() => onInsert(draft)}>{t("insert")}</Button>
    </div>
  </div>;
}
