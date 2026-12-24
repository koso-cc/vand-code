import { memo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import ListChecks from "lucide-react/dist/esm/icons/list-checks";
import X from "lucide-react/dist/esm/icons/x";
import { Button } from "@/components/base/buttons/button";
import { ModalShell } from "@/components/dialogs";
import { useChatStore, type ChatStore } from "@/features/chat/store";
import { sessionKey, type ActiveSession } from "@/features/chat/store/persistence";
import { routedRunsFor, stoppingRuns } from "@/features/chat/store/stream";
import {
  getExecutionPlan, planWorkspaceKey, subscribeExecutionPlans, type ExecutionPlanSnapshot,
} from "./execution-plan-events";
import "./plan.copy";

type Props = { workspace: string; sessionId: string | null };

function sourceConversation(state: ChatStore, plan: ExecutionPlanSnapshot): ActiveSession | undefined {
  const key = sessionKey("codex", plan.sessionId, plan.workspace);
  if (state.archivedSessionKeys[key]) return undefined;
  const matches = (tab: Pick<ActiveSession, "engine" | "sessionId">) => tab.engine === "codex" && tab.sessionId === plan.sessionId;
  const workspace = planWorkspaceKey(plan.workspace);
  const inWorkspace = (tab: Pick<ActiveSession, "workspacePath">) => planWorkspaceKey(tab.workspacePath) === workspace;
  const tabs = state.openTabs.filter(matches);
  const sessions = state.sessions.filter(matches);
  if (tabs.some((tab) => !inWorkspace(tab)) || sessions.some((tab) => tab.remote || !inWorkspace(tab))) {
    return undefined;
  }
  return tabs[0] ?? (sessions.length ? {
    engine: "codex", sessionId: plan.sessionId, workspacePath: sessions[0].workspacePath,
  } : undefined);
}

function stoppableConversation(state: ChatStore, plan: ExecutionPlanSnapshot) {
  const current = getExecutionPlan(plan.workspace, plan.sessionId);
  if (current?.runId !== plan.runId || current.runOrder !== plan.runOrder || current.status !== "running" ||
      stoppingRuns.has(plan.runId)) return undefined;
  const source = sourceConversation(state, plan);
  if (!source) return undefined;
  const key = sessionKey(source.engine, source.sessionId, source.workspacePath);
  const session = state.bySession[key];
  if (!session || (!session.streaming && session.retry === null)) return undefined;
  const routed = routedRunsFor(key);
  return routed.length === 1 && routed[0] === plan.runId ? source : undefined;
}

const statusColors = {
  running: "text-status-blue-text",
  inProgress: "text-status-blue-text",
  completed: "text-status-green-text",
  failed: "text-status-rose-text",
  pending: "text-text-secondary",
  interrupted: "text-text-secondary",
};

export const ExecutionPlan = memo(function ExecutionPlan({ workspace, sessionId }: Props) {
  const plan = useSyncExternalStore(subscribeExecutionPlans, () => getExecutionPlan(workspace, sessionId));
  if (!plan?.steps.length) return null;
  const identity = JSON.stringify([planWorkspaceKey(plan.workspace), plan.sessionId, plan.runId, plan.runOrder]);
  return <PlanEntry key={identity} plan={plan} />;
});

function PlanEntry({ plan }: { plan: ExecutionPlanSnapshot }) {
  const { t } = useTranslation("vandExecutionPlan");
  const [open, setOpen] = useState(false);
  const completed = plan.steps.filter((step) => step.status === "completed").length;
  const total = plan.steps.length;
  return (
    <>
      <Button variant="ghost" size="xs" leadingIcon={ListChecks} aria-haspopup="dialog"
        aria-expanded={open} onClick={() => setOpen(true)}>
        {t("summary", { completed, total })}
      </Button>
      {open && <PlanDialog plan={plan} completed={completed} onClose={() => setOpen(false)} />}
    </>
  );
}

function PlanDialog({ plan, completed, onClose }: { plan: ExecutionPlanSnapshot; completed: number; onClose: () => void }) {
  const { t } = useTranslation("vandExecutionPlan");
  const canStop = useChatStore((state) => Boolean(stoppableConversation(state, plan)));
  const canOpen = useChatStore((state) => Boolean(sourceConversation(state, plan)));
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<"changed" | "stopFailed" | "conversationUnavailable">();
  const submitting = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const total = plan.steps.length;
  const running = plan.status === "running";

  function openConversation() {
    const state = useChatStore.getState();
    const current = getExecutionPlan(plan.workspace, plan.sessionId);
    const source = current?.runId === plan.runId && current.runOrder === plan.runOrder
      ? sourceConversation(state, plan) : undefined;
    if (!source) {
      setFeedback("conversationUnavailable");
      return;
    }
    onClose();
    state.focusTab(source.engine, source.sessionId, source.workspacePath);
  }

  async function stopRun() {
    if (submitting.current) return;
    heading.current?.focus();
    const state = useChatStore.getState();
    const source = stoppableConversation(state, plan);
    if (!source) {
      setConfirming(false);
      setFeedback("changed");
      return;
    }
    submitting.current = true;
    setPending(true);
    setConfirming(false);
    setFeedback(undefined);
    try {
      await state.interrupt(source, plan.runId);
    } catch {
      submitting.current = false;
      setPending(false);
      setFeedback("stopFailed");
    }
  }

  function dismiss() {
    if (confirming) { heading.current?.focus(); setConfirming(false); }
    else onClose();
  }

  return (
    <ModalShell label={t("title")} onClose={dismiss}
      className="w-[min(28rem,calc(100vw-2rem))]" dialogClassName="flex max-h-[75vh] min-h-0 flex-col gap-3">
      <header className="flex items-center justify-between gap-3">
        <h2 ref={heading} tabIndex={-1} className="text-body-1-semibold text-text-primary outline-none">{t("title")}</h2>
        <Button variant="ghost" size="xs" iconOnly leadingIcon={X} aria-label={t("close")} title={t("close")} onClick={dismiss} />
      </header>
      <div>
        <p className="flex flex-wrap items-center justify-between gap-2 text-body-2-medium text-text-secondary">
          <span>{t("progress", { completed, total })}</span>
          <span role="status" className={statusColors[plan.status]}>{t(pending && running ? "stopping" : plan.status)}</span>
        </p>
        <progress className="mt-2 block h-1.5 w-full accent-status-blue-text" max={total} value={completed}
          aria-label={t("progress", { completed, total })} />
      </div>
      <ol className="min-h-0 list-decimal space-y-2 overflow-auto ps-5 text-body-2-medium text-text-primary">
        {plan.steps.map(({ step, status }, index) => (
          <li key={index}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="min-w-0 flex-1 basis-36 [overflow-wrap:anywhere]">{step}</span>
              <span className={statusColors[status]}>{t(status)}</span>
            </div>
          </li>
        ))}
      </ol>
      {feedback && <p role="status" className="text-body-2-medium text-status-rose-text">{t(feedback)}</p>}
      {confirming ? (
        <div className="space-y-2 border-t border-border-button-default pt-3">
          <p className="text-body-2-medium text-text-secondary">{t(canStop ? "stopDescription" : "changed")}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" size="xs" onClick={dismiss}>{t("cancel")}</Button>
            <Button variant="danger" size="xs" disabled={!canStop} onClick={() => void stopRun()}>
              {t("confirmStop")}
            </Button>
          </div>
        </div>
      ) : (
        <footer className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" size="xs" disabled={!canOpen} onClick={openConversation}>
            {t("openConversation")}
          </Button>
          {running && <Button variant="danger" size="xs" disabled={!canStop || pending}
            onClick={() => { heading.current?.focus(); setFeedback(undefined); setConfirming(true); }}>
            {t(pending ? "stopping" : "stop")}
          </Button>}
        </footer>
      )}
    </ModalShell>
  );
}
