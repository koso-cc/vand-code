import { invoke } from "@tauri-apps/api/core";
import type { Role } from "./team";

export type PlannedAssignment = { role: Role; prompt: string; dependsOn: number[] };

export type PlanAssignmentsInput = {
  goal: string;
  model: string;
  provider: string;
  email: string;
  locale: string;
};

/** Request a draft for review. The native command validates the response. */
export async function planAssignments({
  goal, model, provider, email, locale,
}: PlanAssignmentsInput): Promise<PlannedAssignment[]> {
  return invoke<PlannedAssignment[]>("vand_team_plan", { goal, model, provider, email, locale });
}
