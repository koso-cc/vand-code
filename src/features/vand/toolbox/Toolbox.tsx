import { lazy, Suspense, memo, useCallback, useImperativeHandle, useState } from "react";
import { useTranslation } from "react-i18next";
import { Monitor, Archive, Contact, ArrowLeft, BookOpen, Bug, ClipboardList, FileCode2, GitFork, Images, Layers, LayoutList, ListChecks, PanelsTopLeft, Users, X } from "lucide-react";
import { Button } from "@/components/base/buttons/button";
import { ModalShell } from "@/components/dialogs";
import { sessionKey, useChatStore } from "@/features/chat/store";
import type { Profile } from "../billing";
import { MemoryPanel } from "../memory/MemoryPanel";
import { NavigatePanel } from "../navigate/NavigatePanel";
import { BriefPanel } from "../brief/BriefPanel";
import { CheckPanel } from "./CheckPanel";
import { RoleTemplates } from "../team/RoleTemplates";
import { BackupPanel, DraftRecovery, RecoveryHint } from "../backup/BackupPanel";
import { HistoryPanel } from "./HistoryPanel";
import { toolAvailable, toolGroups, type ToolRef, type Command, type PanelRef } from "./commands";
import "./toolbox.css";

const Preview = lazy(() => import("../preview/PreviewPanel").then(m => ({ default: m.PreviewPanel })));

const icons = { live: Monitor, memory: BookOpen, code: FileCode2, brief: Images, fix: Bug, test: ListChecks,
  fork: GitFork, review: ClipboardList, team: Users, tasks: LayoutList, context: Layers, roles: Contact, backup: Archive };

interface Props {
  profile: Profile;
  workspace: string;
  sessionId: string | null;
  supportsImages: boolean;
  openPanel: ToolRef;
  review: PanelRef;
  team: PanelRef;
  tasks?: PanelRef;
  context?: PanelRef;
  hideTrigger?: boolean;
}

export const ToolboxTrigger = memo(function ToolboxTrigger({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  const { t } = useTranslation("vandTools");
  return (
    <button
      type="button"
      disabled={disabled}
      aria-haspopup="dialog"
      aria-label={t("tools")}
      title={t("tools")}
      onClick={onClick}
      className="flex h-[30px] shrink-0 cursor-pointer items-center gap-1 rounded-full py-[5px] pr-2.5 pl-2 text-body-medium whitespace-nowrap text-text-secondary outline-none transition-colors duration-150 ease hover:bg-background-primary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-not-allowed disabled:opacity-40"
    >
      <PanelsTopLeft className="size-4 shrink-0 text-foreground-icon-secondary" aria-hidden />
      <span className="max-md:hidden">{t("tools")}</span>
    </button>
  );
});

export const Toolbox = memo(function Toolbox({ profile, workspace, sessionId, supportsImages, openPanel, review, team, tasks, context, hideTrigger = false }: Props) {
  const { t } = useTranslation("vandTools");
  const [page, setPage] = useState<Command>();
  const close = useCallback(() => setPage(undefined), []);
  const open = useCallback((name: Command) => {
    if (!toolAvailable(name)) return;
    const external = name === "review" ? review.current
      : name === "team" ? team.current
      : name === "tasks" ? tasks?.current
      : name === "context" ? context?.current
      : null;
    if (external) { close(); external(); }
    else setPage(name);
  }, [close, review, team, tasks, context]);
  useImperativeHandle(openPanel, () => open, [open]);

  const insert = useCallback((value: string) => {
    const key = sessionKey("codex", sessionId, workspace);
    const state = useChatStore.getState();
    const previous = state.drafts[key] ?? "";
    if (value.trim()) state.setDraft(key, previous ? previous + "\n\n" + value : value);
    close();
  }, [workspace, sessionId, close]);
  const props = { workspace, sessionId, profile, supportsImages, onInsert: insert, onClose: close };
  return <>
    <DraftRecovery {...props} />
    {!hideTrigger && <Button variant="ghost" size="xs" className="vt-launch" leadingIcon={PanelsTopLeft} aria-haspopup="dialog"
      aria-expanded={!!page} onClick={() => open("tools")}>{t("tools")}</Button>}
    {page && <ModalShell label={t(page)} onClose={close}
      className={page === "live" ? "w-[min(80rem,calc(100vw-1.5rem))] max-h-[calc(100dvh_-_2rem)] overflow-y-auto" : "w-[min(44rem,calc(100vw-1.5rem))] max-h-[calc(100dvh_-_2rem)] overflow-y-auto"}>
      <section className="vt-panel space-y-4 text-body-2-medium text-text-primary [overflow-wrap:anywhere]">
        <header className="flex items-center gap-2">
          {page !== "tools" && <Button variant="ghost" size="small" iconOnly leadingIcon={ArrowLeft}
            aria-label={t("back")} onClick={() => open("tools")} />}
          <h2 className="flex-1 text-title-3-semibold">{t(page)}</h2>
          <Button variant="ghost" size="small" iconOnly leadingIcon={X} aria-label={t("translation:common.close")} onClick={close} />
        </header>
        {page === "tools" && <>
          <RecoveryHint {...props} onOpen={() => open("backup")} />
          <div className="vt-grid vt-sections">
            {toolGroups.map(group => {
              const items = group.items.filter(toolAvailable);
              if (!items.length) return null;
              return <div key={group.key} className="vt-section">
                <h3 className="vt-section-title">{t(group.key)}</h3>
                <div className="vt-section-grid">
                  {items.map(name => {
                    const Icon = icons[name];
                    return <button key={name} type="button" onClick={() => open(name)}>
                      <Icon size={17} aria-hidden="true" /><span>{t(name)}</span><code>/{name}</code>
                    </button>;
                  })}
                </div>
              </div>;
            })}
          </div>
          <p className="text-caption-1-regular text-text-secondary">{t("intro")}</p>
        </>}
        {page === "team" && <p role="status">{t("noTeam")}</p>}
        {page === "memory" && <MemoryPanel {...props} />}
        {page === "code" && <NavigatePanel {...props} />}
        {page === "live" && <Suspense fallback={<p role="status">…</p>}><Preview {...props}/></Suspense>}
        {page === "brief" && <BriefPanel {...props} />}
        {page === "backup" && <BackupPanel {...props} />}
        {page === "roles" && <RoleTemplates {...props} />}
        {page === "fork" && <HistoryPanel {...props} />}
        {(page === "fix" || page === "test") && <CheckPanel {...props} mode={page} />}
      </section>
    </ModalShell>}
  </>;
});
