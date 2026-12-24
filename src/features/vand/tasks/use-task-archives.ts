import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { subscribeTauriEvent } from "@/hooks/use-tauri-event";
import { listReviews } from "../review/api";
import { archivedTasks, type ArchivedTask, type Project } from "./task-model";

type Archive = { status: "loading" | "ready" | "failed"; tasks: ArchivedTask[] };
export const archiveBatchSize = 4;

export function useTaskArchives(primary: Project | undefined, enabled: boolean) {
  const [archives, setArchives] = useState<ReadonlyMap<string, Archive>>(new Map());
  const records = useRef(new Map<string, Archive>());
  const refreshAfter = useRef(new Set<string>());
  const mounted = useRef(false);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      records.current.clear();
      refreshAfter.current.clear();
    };
  }, []);

  const load = useCallback(function load(project: Project, refresh = false) {
    if (!mounted.current) return;
    const current = records.current.get(project.key);
    if (current?.status === "loading") {
      if (refresh) refreshAfter.current.add(project.key);
      return;
    }
    if (current && !refresh) return;
    const request: Archive = { status: "loading", tasks: current?.tasks ?? [] };
    records.current.set(project.key, request);
    setArchives(new Map(records.current));

    function settle(next: Archive) {
      if (records.current.get(project.key) !== request) return;
      records.current.set(project.key, next);
      if (refreshAfter.current.delete(project.key)) load(project, true);
      else setArchives(new Map(records.current));
    }

    void listReviews(project.path).then(
      (rows) => settle({ status: "ready", tasks: archivedTasks(project, rows) }),
      () => settle({ status: "failed", tasks: request.tasks }),
    );
  }, []);

  useEffect(() => {
    if (!primary || !enabled) return;
    load(primary);
    // The event carries no workspace. Keep the selected project's archive
    // current without asking for every project on each completed turn.
    return subscribeTauriEvent(() => listen("vand-reviews-changed", () => load(primary, true)).catch(() => () => {}));
  }, [primary, enabled, load]);

  return { archives, load };
}
