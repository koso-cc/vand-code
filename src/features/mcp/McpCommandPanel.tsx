/**
 * `/mcp`：输入框里敲 `/mcp`（或在 `/` 选择器里点它）弹出的 MCP 面板——
 * 相当于 CLI 的 `/mcp` 交互命令，按当前会话引擎列出配置清单与运行时状态。
 *
 * 数据来自与设置页同一个 `mcp_inventory` 命令（`useMcpInventory`），因此两处
 * 使用相同的配置和会话状态筛选。检测结果单独记录，检测仅由用户主动发起。
 */
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import RefreshCw from "lucide-react/dist/esm/icons/refresh-cw";
import Settings from "lucide-react/dist/esm/icons/settings";
import { Button } from "@/components/base/buttons/button";
import { CenteredSpinner, EmptyState } from "@/components/base/empty-state";
import {
  ActionFeedbackIcon,
  useActionFeedback,
  type ActionFeedback,
} from "@/components/base/action-feedback";
import { ModalShell } from "@/components/dialogs";
import { LocalOnlyNotice } from "@/components/application/settings/local-only-notice";
import { isWeb } from "@/lib/transport";
import { useChatStore } from "@/features/chat/store";
import { McpDetailDialog } from "./McpDetailDialog";
import { McpConfigList, McpSourceHint, RuntimeBlock } from "./McpSection";
import { probeable, useMcpProbeStore } from "./probe-store";
import { McpCheckControls, McpNameSearch, useMcpConfigView } from "./McpInventoryFilters";
import { configErrorText, engineLabel, openMcpSettings } from "./labels";
import { useMcpPanel } from "./panel";
import type { McpConfigEntry, McpEngineInventory, McpLaunchMode } from "./types";
import { useMcpInventory } from "./useMcpInventory";

export function McpCommandPanel() {
  const open = useMcpPanel((state) => state.open);
  if (!open) return null;
  return <PanelBody />;
}

/** Title + 检测全部 / 刷新 / 管理; the parent owns the refresh feedback cycle. */
function PanelHeader({
  label,
  loading,
  probingAll,
  probeableCount,
  refreshFeedback,
  onProbeAll,
  onRefresh,
  onManage,
}: {
  label: string;
  loading: boolean;
  probingAll: boolean;
  probeableCount: number;
  refreshFeedback: ActionFeedback;
  onProbeAll: () => void;
  onRefresh: () => void;
  onManage: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="min-w-0 flex-1 basis-48 break-words text-title-3-medium text-text-primary">
        {t("mcp.command.heading", { name: label })}
      </h3>
      <Button
        variant="secondary"
        size="small"
        title={t("vandMcpCenter:checkHint")}
        disabled={loading || probingAll || probeableCount === 0}
        onClick={onProbeAll}
      >
        {t("mcp.probe.checkAll")}
      </Button>
      <Button
        variant="secondary"
        size="small"
        disabled={loading || refreshFeedback === "running"}
        onClick={onRefresh}
      >
        <ActionFeedbackIcon icon={RefreshCw} feedback={refreshFeedback} spin />
        {t("common.refresh")}
      </Button>
      <Button
        variant="secondary"
        size="small"
        leadingIcon={Settings}
        onClick={onManage}
      >
        {t("mcp.command.manage")}
      </Button>
    </div>
  );
}

/** First-paint spinner and load errors; background reloads keep the list. */
function PanelStatus({
  loading,
  hasInventory,
  error,
}: {
  loading: boolean;
  hasInventory: boolean;
  error: string | { message: string } | null;
}) {
  if (loading && !hasInventory) {
    return <CenteredSpinner className="py-8" />;
  }
  if (typeof error === "string") {
    return (
      <p role="alert" className="text-body-2-regular text-text-error-primary">
        {error}
      </p>
    );
  }
  if (error) {
    return (
      <p role="alert" className="text-body-2-regular text-text-error-primary">
        {error.message}
      </p>
    );
  }
  return null;
}

/** Toggle/probe failures, shown under the inventory status block. */
function PanelAlerts({
  toggleError,
  probeError,
}: {
  toggleError: string | null;
  probeError: string | null;
}) {
  return (
    <>
      {toggleError ? (
        <p role="alert" className="text-body-2-regular text-text-error-primary">
          {toggleError}
        </p>
      ) : null}
      {probeError ? (
        <p role="alert" className="text-body-2-regular text-text-error-primary">
          {probeError}
        </p>
      ) : null}
    </>
  );
}

/** Support / config-error statements for the session engine. */
function PanelNotices({
  engine,
  label,
}: {
  engine: McpEngineInventory | null;
  label: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      {engine?.support === "none" ? (
        <p className="rounded-2lg bg-background-tertiary-default px-3 py-2 text-caption-1-regular text-text-secondary">
          {t("mcp.support.none", { name: label })}
        </p>
      ) : null}
      {engine && engine.support !== "none" && engine.config.errors.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {engine.config.errors.map((error) => (
            <li
              key={`${error.source}:${error.path}`}
              className="rounded-2lg border border-separator-border px-3 py-2 text-caption-1-regular"
            >
              <span className="text-text-error-primary">{error.message}</span>
              <span className="ml-2 break-all font-mono text-text-tertiary">
                {error.path}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/** Availability notices, shown after the config/runtime sections. */
function PanelAvailability({ engine }: { engine: McpEngineInventory | null }) {
  const { t } = useTranslation();
  return (
    <>
      {engine && engine.support !== "none" && !engine.available ? (
        <p className="rounded-2lg bg-background-tertiary-default px-3 py-2 text-caption-1-regular text-text-secondary">
          {t("mcp.notInstalled")}
        </p>
      ) : null}
      {engine && engine.support === "native" && engine.config.entries.length > 0 ? (
        <p className="text-caption-1-regular text-text-tertiary">
          {t("mcp.detail.restartHint")}
        </p>
      ) : null}
    </>
  );
}

/** Config list and manual check results for the current session's engine. */
function PanelConfigSection({
  engine,
  pendingId,
  selectedId,
  workspacePath,
  configView,
  onOpen,
  onToggle,
  onLaunchMode,
}: {
  engine: McpEngineInventory;
  pendingId: string | null;
  selectedId: string | null;
  workspacePath: string | null;
  configView: ReturnType<typeof useMcpConfigView>;
  onOpen: (entry: McpConfigEntry) => void;
  onToggle: (entry: McpConfigEntry, enabled: boolean) => void;
  onLaunchMode: (entry: McpConfigEntry, mode: McpLaunchMode) => void;
}) {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-2">
      <h4 className="text-body-medium text-text-primary">{t("mcp.config.title")}</h4>
      <McpCheckControls view={configView} />
      {configView.visibleEntries.length === 0 ? (
        <EmptyState className="py-4">
          <p className="text-body-2-regular">
            {t(engine.config.entries.length ? "vandMcpCenter:configNoMatch" : "mcp.config.empty")}
          </p>
        </EmptyState>
      ) : (
        <McpConfigList
          entries={configView.visibleEntries}
          pendingId={pendingId}
          selectedId={selectedId}
          workspacePath={workspacePath}
          onOpen={onOpen}
          onToggle={onToggle}
          onLaunchMode={onLaunchMode}
        />
      )}
      <McpSourceHint sources={engine.sources} initiallyOpen={engine.config.entries.length === 0} />
    </section>
  );
}

function PanelBody() {
  const { t } = useTranslation();
  const closePanel = useMcpPanel((state) => state.closePanel);
  const engineId = useChatStore((state) => state.active?.engine ?? null);
  const workspacePath = useChatStore((state) => state.active?.workspacePath ?? null);
  const store = useMcpInventory(workspacePath);
  const hasInventory = store.inventoryWorkspace === workspacePath && Boolean(store.inventory);
  const engine = hasInventory ? (store.inventory?.engines.find((item) => item.id === engineId) ?? null) : null;
  const [query, setQuery] = useState("");
  const configView = useMcpConfigView(query, workspacePath, engine?.config.entries);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // 弹窗跟随回读后的清单（切换后显示真实状态）。
  const selected = engine?.config.entries.find((entry) => entry.id === selectedId) ?? null;
  const [toggleError, setToggleError] = useState<string | null>(null);
  const refreshAction = useActionFeedback({ spin: true });
  const probeAll = useMcpProbeStore((state) => state.probeAll);
  const probingAll = useMcpProbeStore((state) => state.runningAll);
  const probeError = useMcpProbeStore((state) => state.error);
  const label = engineId ? engineLabel(engineId) : t("mcp.command.title");
  const probeableCount = useMemo(
    () => (engine?.config.entries ?? []).filter((entry) => entry.enabled && probeable(entry)).length,
    [engine],
  );

  const handleToggle = (entry: McpConfigEntry, enabled: boolean) => {
    setToggleError(null);
    void store.setEnabled(entry, enabled).catch((error: unknown) => {
      setToggleError(configErrorText(t, error));
    });
  };
  const handleLaunchMode = (entry: McpConfigEntry, mode: McpLaunchMode) => {
    setToggleError(null);
    void store.setLaunchMode(entry, mode).catch((error: unknown) => {
      setToggleError(error instanceof Error ? error.message : String(error));
    });
  };

  const handleRefresh = () => {
    if (refreshAction.feedback === "running") return;
    void refreshAction.start(() => store.reload()).catch(() => undefined);
  };

  return (
    <ModalShell
      onClose={closePanel}
      label={t("mcp.command.title")}
      className="w-[560px] max-w-[94vw]"
      dialogClassName="flex max-h-[70vh] flex-col gap-3"
    >
      {!isWeb ? <PanelHeader
        label={label}
        loading={store.loading}
        probingAll={probingAll}
        probeableCount={probeableCount}
        refreshFeedback={refreshAction.feedback}
        onProbeAll={() => void probeAll(engine?.config.entries ?? [], workspacePath, { force: true })}
        onRefresh={handleRefresh}
        onManage={() => {
          closePanel();
          openMcpSettings(engineId ?? "claude", query);
        }}
      /> : null}

      {isWeb ? (
        <LocalOnlyNotice message={t("mcp.desktopOnly")} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
          <PanelStatus loading={store.loading} hasInventory={hasInventory} error={store.error} />
          <PanelAlerts toggleError={toggleError} probeError={probeError} />
          <PanelNotices engine={engine} label={label} />
          {engine && engine.support !== "none" ? (
            <>
              <div className="shrink-0">
                <McpNameSearch query={query} onChange={setQuery} />
              </div>
              {probeableCount > 0 ? (
                <p className="text-caption-1-regular text-text-secondary">{t("vandMcpCenter:checkScope")}</p>
              ) : null}
              <PanelConfigSection
                engine={engine}
                configView={configView}
                pendingId={store.pendingId}
                selectedId={selected?.id ?? null}
                workspacePath={workspacePath}
                onOpen={(entry) => setSelectedId(entry.id)}
                onToggle={handleToggle}
                onLaunchMode={handleLaunchMode}
              />
              <RuntimeBlock key={engine.id} section={engine.runtime} filter="all" query={query} />
            </>
          ) : null}
          <PanelAvailability engine={engine} />
        </div>
      )}

      {selected ? (
        <McpDetailDialog
          entry={selected}
          pending={store.pendingId === selected.id}
          workspacePath={workspacePath}
          onToggle={(enabled) => handleToggle(selected, enabled)}
          onLaunchMode={(mode) => handleLaunchMode(selected, mode)}
          onClose={() => setSelectedId(null)}
        />
      ) : null}
    </ModalShell>
  );
}
