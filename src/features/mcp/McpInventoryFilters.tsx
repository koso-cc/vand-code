import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Search from "lucide-react/dist/esm/icons/search";
import { Input } from "@/components/base/input/input";
import { probeStateFor, useMcpProbeStore } from "./probe-store";
import type { McpConfigEntry, McpProbeStatus } from "./types";
import "./mcpCenter.copy";

const CHECK_STATUSES = ["all", "connected", "needs_auth", "failed", "unsupported", "unchecked"] as const;
type CheckFilter = (typeof CHECK_STATUSES)[number];
const EMPTY_ENTRIES: McpConfigEntry[] = [];

export function useMcpConfigView(query: string, workspace: string | null, entries = EMPTY_ENTRIES) {
  const [filter, setFilter] = useState<CheckFilter>("all");
  const results = useMcpProbeStore((state) => state.results);
  const status = useMemo(() => {
    const counts = { all: entries.length, connected: 0, needs_auth: 0, failed: 0, unsupported: 0, unchecked: 0 };
    const byEntry = new Map<McpConfigEntry, McpProbeStatus | "unchecked">();
    let enabled = 0;
    let checkedAt: number | null = null;
    for (const entry of entries) {
      if (entry.enabled) enabled += 1;
      const state = probeStateFor(results, entry, workspace);
      const result = state?.result.status ?? "unchecked";
      if (state && (checkedAt === null || state.checkedAt > checkedAt)) checkedAt = state.checkedAt;
      byEntry.set(entry, result);
      counts[result] += 1;
    }
    return { counts, byEntry, enabled, checkedAt };
  }, [entries, results, workspace]);
  const needle = query.trim().toLowerCase();
  const visibleEntries = useMemo(
    () => filter === "all" && !needle ? entries : entries.filter((entry) =>
      (!needle || entry.name.toLowerCase().includes(needle)) &&
      (filter === "all" || status.byEntry.get(entry) === filter),
    ),
    [entries, filter, needle, status.byEntry],
  );
  return { counts: status.counts, enabled: status.enabled, checkedAt: status.checkedAt, filter, setFilter, visibleEntries };
}

type ConfigView = ReturnType<typeof useMcpConfigView>;

export function McpNameSearch({ query, onChange }: { query: string; onChange: (value: string) => void }) {
  const { t } = useTranslation();
  return (
    <Input
      aria-label={t("mcp.searchPlaceholder")}
      placeholder={t("mcp.searchPlaceholder")}
      leadingIcon={Search}
      size="small"
      className="min-w-0 flex-1 basis-40"
      value={query}
      onChange={onChange}
    />
  );
}

export const MCP_STATUS_SELECT = "h-8 min-w-0 max-w-full rounded-lg border border-separator-border bg-background-primary-default px-2 text-body-2-regular text-text-primary focus-visible:outline-2 focus-visible:outline-border-focus-ring";

export function McpCheckControls({ view }: { view: ConfigView }) {
  const { t, i18n } = useTranslation("vandMcpCenter");
  const timeFormat = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { hour: "2-digit", minute: "2-digit" }),
    [i18n.language],
  );
  const configured = view.counts.all;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="text-caption-1-regular text-text-secondary">
          {t("configCount", { configured, enabled: view.enabled, disabled: configured - view.enabled })}
        </span>
        {configured > 0 ? (
          <label className="flex min-w-0 flex-wrap items-center gap-1.5 text-caption-1-regular text-text-secondary">
            {t("checkFilter")}
            <select
              className={MCP_STATUS_SELECT}
              value={view.filter}
              onChange={(event) => view.setFilter(event.currentTarget.value as CheckFilter)}
            >
              {CHECK_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {t(`checkStatus.${status}`)} ({view.counts[status]})
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {view.checkedAt !== null ? (
          <span className="text-caption-1-regular text-text-tertiary">
            {t("lastChecked", { time: timeFormat.format(view.checkedAt) })}
          </span>
        ) : null}
      </div>
    </div>
  );
}
