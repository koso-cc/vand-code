import type { Assignment, Member } from "./team";

// Dependencies always point left. The visual order is a topological order,
// so edits can renumber a graph without changing the meaning of another edge.
export function validDependencies(rows: { dependsOn?: number[] }[]) {
  return rows.every(({ dependsOn = [] }, i) =>
    Array.isArray(dependsOn) && new Set(dependsOn).size === dependsOn.length &&
    dependsOn.every(n => Number.isInteger(n) && n >= 0 && n < i));
}

export function removeAssignment(tasks: Assignment[], removed: number) {
  return tasks.filter((_, i) => i !== removed).map(task => ({
    ...task, dependsOn: task.dependsOn?.filter(n => n !== removed).map(n => n > removed ? n - 1 : n),
  }));
}

// A child already includes the files of its ancestors. Copying the ancestor
// separately can cause a false conflict when a child edited the same file.
export function leafSources(rows: { dependsOn?: number[] }[], selected: number[]) {
  const ancestors = new Set<number>();
  function visit(i: number) {
    for (const n of rows[i]?.dependsOn ?? []) {
      if (ancestors.has(n)) continue;
      ancestors.add(n);
      visit(n);
    }
  }
  selected.forEach(visit);
  return selected.filter(n => !ancestors.has(n));
}

export function cancelBlocked(rows: Member[]) {
  const result = rows.slice();
  for (const [i, row] of result.entries()) {
    if (row.status !== "pending" && row.status !== "waiting") continue;
    if (row.dependsOn?.some(n => ["failed", "cancelled", "unknown"].includes(result[n].status))) {
      result[i] = { ...row, status: "cancelled", issue: "blocked" };
    }
  }
  return result;
}
