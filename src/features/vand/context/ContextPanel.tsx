import { memo, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import Layers from "lucide-react/dist/esm/icons/layers";
import X from "lucide-react/dist/esm/icons/x";
import { Button } from "@/components/base/buttons/button";
import { ModalShell } from "@/components/dialogs";
import { useScopedSession } from "@/features/chat/split/session-scope";
import { useChatStore, type ChatStore } from "@/features/chat/store";
import { sessionKey } from "@/features/chat/store/persistence";
import { contextTokens, explicitContextPaths } from "./context-data";
import "./context.copy";

type Scope = { workspace: string; sessionId: string | null };
type Action = "compact" | "resume";

const pendingActions = new Map<string, Action>();
const actionChanges = new EventTarget();

function subscribeActions(listener: () => void) {
  actionChanges.addEventListener("change", listener);
  return () => actionChanges.removeEventListener("change", listener);
}

function findOpenTab(state: ChatStore, { workspace, sessionId }: Scope) {
  return state.openTabs.find((tab) =>
    tab.engine === "codex" && tab.workspacePath === workspace && tab.sessionId === sessionId,
  );
}

function actionBlock(state: ChatStore, scope: Scope, key: string) {
  if (!scope.sessionId || !key || !findOpenTab(state, scope)) return "noSession";
  const session = state.bySession[key];
  if (session?.deliveryUncertain) return "uncertain";
  if (!session || state.streamingByKey[key] || session.streaming || session.loading ||
      session.compaction || session.queue.length) return "busy";
  return null;
}

export const ContextPanel = memo(function ContextPanel({
  workspace,
  sessionId,
  openPanel,
  quietWhenIdle = false,
}: Scope & { openPanel?: React.RefObject<(() => void) | null>; quietWhenIdle?: boolean }) {
  const tab = useScopedSession();
  const key = tab?.engine === "codex" && tab.workspacePath === workspace && tab.sessionId === sessionId
    ? sessionKey(tab.engine, sessionId, workspace) : "";
  return (
    <ContextEntry
      key={JSON.stringify([workspace, sessionId, key])}
      scope={{ workspace, sessionId }}
      chatKey={key}
      openPanel={openPanel}
      quietWhenIdle={quietWhenIdle}
    />
  );
});

function ContextEntry({
  scope,
  chatKey,
  openPanel,
  quietWhenIdle = false,
}: {
  scope: Scope;
  chatKey: string;
  openPanel?: React.RefObject<(() => void) | null>;
  quietWhenIdle?: boolean;
}) {
  const { t } = useTranslation("vandContext");
  const [open, setOpen] = useState(false);
  useImperativeHandle(openPanel, () => () => setOpen(true), []);

  return (
    <>
      {!quietWhenIdle && (
        <Button variant="ghost" size="xs" leadingIcon={Layers}
          aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
          {t("title")}
        </Button>
      )}
      {open && <ContextDialog scope={scope} chatKey={chatKey} onClose={() => setOpen(false)} />}
    </>
  );
}

function ContextDialog({ scope, chatKey, onClose }: { scope: Scope; chatKey: string; onClose: () => void }) {
  const { t } = useTranslation("vandContext");
  const session = useChatStore((state) => state.bySession[chatKey]);
  const draft = useChatStore((state) => chatKey ? state.drafts[chatKey] ?? "" : "");
  const blocked = useChatStore((state) => actionBlock(state, scope, chatKey));
  const pending = useSyncExternalStore(subscribeActions, () => pendingActions.get(chatKey));
  const heading = useRef<HTMLHeadingElement>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<"compactError" | "resumeError">();
  const messages = session?.messages;
  const { historyPaths, draftPaths } = useMemo(() => explicitContextPaths(messages ?? [], draft), [messages, draft]);
  const { used, remaining, window } = contextTokens(session?.usage);
  const historyUnknown = Boolean(scope.sessionId && (!session || session.historyEvicted || session.loading && !messages?.length));
  const historyPartial = !historyUnknown && session?.nextBefore != null;
  const disabled = Boolean(blocked || pending);

  function dismiss() {
    if (confirm) setConfirm(false);
    else onClose();
  }

  async function run(action: Action) {
    const state = useChatStore.getState();
    const target = findOpenTab(state, scope);
    if (!target || actionBlock(state, scope, chatKey) || pendingActions.has(chatKey)) return;
    // Disabling a clicked button can drop focus to the document body in
    // WebView2. Keep Escape within the modal throughout the request.
    heading.current?.focus({ preventScroll: true });
    pendingActions.set(chatKey, action);
    actionChanges.dispatchEvent(new Event("change"));
    setConfirm(false);
    setError(undefined);
    try {
      if (action === "compact") {
        await state.compactContext(chatKey, { trigger: "manual" });
        const settled = useChatStore.getState().bySession[chatKey];
        if (settled?.error || settled?.deliveryUncertain) setError("compactError");
      } else {
        // A host-initiated prompt uses the existing launch error path and leaves the composer draft alone.
        await state.send(t("continuePrompt"), [], { onStarted: () => {} }, target);
      }
    } catch {
      setError(action === "compact" ? "compactError" : "resumeError");
    } finally {
      pendingActions.delete(chatKey);
      actionChanges.dispatchEvent(new Event("change"));
    }
  }

  const tokenLabel = (count?: number) => count === undefined ? t("unknown") : t("tokens", { count });
  const title = t(confirm ? "confirmTitle" : "title");
  const status = pending === "compact" || session?.compaction ? "compacting"
    : pending === "resume" ? "resuming" : blocked;

  return (
    <ModalShell label={title} onClose={dismiss}
      className="w-full max-w-[min(28rem,calc(100vw_-_2rem))] max-h-[calc(100dvh_-_2rem)] overflow-y-auto">
      <div className="flex items-center justify-between gap-2">
        <h2 ref={heading} tabIndex={-1} className="text-title-3-semibold text-text-primary outline-none">{title}</h2>
        {!confirm && <Button variant="ghost" size="small" iconOnly leadingIcon={X} autoFocus
          aria-label={t("translation:common.close")} onClick={dismiss} />}
      </div>
      {confirm ? (
        <>
          <p className="mt-2 text-caption-1-regular text-text-secondary">{t("confirmBody")}</p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button variant="secondary" size="small" autoFocus onClick={dismiss}>{t("translation:common.cancel")}</Button>
            <Button variant="primary" size="small" disabled={disabled} onClick={() => void run("compact")}>{t("confirm")}</Button>
          </div>
        </>
      ) : (
        <>
          <h3 className="mt-3 text-callout-semibold text-text-primary">{t("usage")}</h3>
          <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-2 text-caption-1-regular">
            {([["used", used], ["remaining", remaining], ["window", window]] as const).map(([label, value]) => (
              <div key={label}>
                <dt className="text-text-secondary">{t(label)}</dt>
                <dd className="text-text-primary tabular-nums">{tokenLabel(value)}</dd>
              </div>
            ))}
          </dl>
          {used !== undefined && window !== undefined && <div className="mt-2 flex items-center gap-3">
            <progress aria-label={t("usage")} max={window} value={Math.min(used, window)}
              className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full accent-current" />
            <span className="text-caption-1-regular text-text-secondary tabular-nums">{Math.round(1000 * used / window) / 10}%</span>
          </div>}
          <PathList label={t("historyFiles")} paths={historyPaths} empty={t(historyUnknown ? "unknown" : "emptyFiles")} />
          {historyPartial && <p className="mt-1 text-caption-1-regular text-text-secondary">{t("partialHistory")}</p>}
          {draftPaths.length > 0 && <PathList label={t("draftFiles")} paths={draftPaths} empty={t("emptyFiles")} />}
          {scope.sessionId && <p className="mt-3 text-caption-1-regular text-text-secondary">
            {t("notice", { prompt: t("continuePrompt") })}
          </p>}
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button variant="secondary" size="small" disabled={disabled} onClick={() => setConfirm(true)}>{t("compact")}</Button>
            <Button variant="primary" size="small" disabled={disabled} onClick={() => void run("resume")}>{t("resume")}</Button>
          </div>
        </>
      )}
      <div role="status" className="text-caption-1-regular text-text-secondary">{status && <p className="mt-2">{t(status)}</p>}</div>
      {error && <p role="alert" className="mt-2 text-caption-1-regular text-text-error-primary">{t(error)}</p>}
    </ModalShell>
  );
}

function PathList({ label, paths, empty }: { label: string; paths: string[]; empty: string }) {
  return (
    <section className="mt-3">
      <h3 className="text-callout-semibold text-text-primary">{label}</h3>
      {paths.length ? (
        <ul className="mt-1 space-y-1 text-caption-1-regular text-text-secondary">
          {paths.map((path) => <li key={path} className="break-all"><bdi>{path}</bdi></li>)}
        </ul>
      ) : <p className="mt-1 text-caption-1-regular text-text-secondary">{empty}</p>}
    </section>
  );
}
