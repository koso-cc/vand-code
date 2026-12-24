import type { EngineEventPayload } from "@/lib/events";

const stepStatuses = ["pending", "inProgress", "completed"] as const;
const runStatuses = ["running", "completed", "failed", "interrupted"] as const;
type StepStatus = (typeof stepStatuses)[number];
export type RunStatus = (typeof runStatuses)[number];
type Step = { step: string; status: StepStatus };

export type ExecutionPlanSnapshot = {
  workspace: string;
  sessionId: string;
  runId: string;
  runOrder: number;
  revision: number;
  status: RunStatus;
  steps: Step[];
};

const plans = new Map<string, ExecutionPlanSnapshot>();
const listeners = new Set<() => void>();
const maxSessions = 64;
let evictedThrough = 0;

export function planWorkspaceKey(path: string) {
  const normalized = path.replace(/\\/g, "/").replace(/^\/\/\?\//, "").replace(/\/+$/, "");
  return /^[a-z]:/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

function planKey(workspace: string, sessionId: string) {
  return JSON.stringify([planWorkspaceKey(workspace), sessionId]);
}

export function getExecutionPlan(workspace: string, sessionId: string | null) {
  return sessionId ? plans.get(planKey(workspace, sessionId)) : undefined;
}

export function subscribeExecutionPlans(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function hasStatus<T extends string>(allowed: readonly T[], status: unknown): status is T {
  return typeof status === "string" && allowed.some((value) => value === status);
}

function isStep(item: unknown): item is Step {
  if (!item || typeof item !== "object") return false;
  const { step, status } = item as Partial<Step>;
  return typeof step === "string" && Boolean(step.trim()) && hasStatus(stepStatuses, status);
}

export function receiveExecutionPlan(event: Pick<EngineEventPayload, "engine" | "runId" | "sessionId" | "seq" | "data">) {
  const { engine, runId, sessionId, seq, data } = event;
  if (engine !== "codex" || !runId || !sessionId || !Number.isSafeInteger(seq) || seq < 1 ||
      !data || typeof data !== "object") return;
  const { workspace, runOrder, status, steps } = data as Partial<ExecutionPlanSnapshot>;
  if (typeof workspace !== "string" || !workspace || typeof runOrder !== "number" ||
      !Number.isSafeInteger(runOrder) || runOrder < 1 || !hasStatus(runStatuses, status) ||
      !Array.isArray(steps) || !steps.every(isStep)) return;

  const key = planKey(workspace, sessionId);
  const previous = plans.get(key);
  if (previous) {
    if (runOrder < previous.runOrder) return;
    if (runOrder === previous.runOrder && (runId !== previous.runId || seq <= previous.revision ||
        previous.status !== "running")) return;
  } else if (runOrder <= evictedThrough) {
    return;
  }

  // Each frame is a full snapshot, including the terminal frame. A new run
  // starts with an empty plan and supersedes any checklist from the last turn.
  plans.delete(key);
  plans.set(key, { workspace, sessionId, runId, runOrder, revision: seq, status, steps });
  if (plans.size > maxSessions) {
    const oldest = plans.entries().next().value;
    if (oldest) {
      plans.delete(oldest[0]);
      evictedThrough = Math.max(evictedThrough, oldest[1].runOrder);
    }
  }
  listeners.forEach((listener) => listener());
}
