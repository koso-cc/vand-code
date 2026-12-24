import { useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { ipc } from "@/lib/ipc";
import { useChatStore, type ActiveSession } from "@/features/chat/store";
import { useVandProfile } from "./VandAccount";
import { modelAuthorization, modelPreferenceKey, readModelPreferences, saveModelPreferences } from "./modelPicker";
import { persistTabs, sessionKey } from "@/features/chat/store/persistence";
import { VandModelPicker } from "./VandModelPicker";
import { projectRoute, routeGroup, selectVandRoute, setProjectRoute, type ProjectDefault } from "./sessionRouting";

function watchProject(notify: () => void) {
  window.addEventListener("vand-project-model", notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener("vand-project-model", notify);
    window.removeEventListener("storage", notify);
  };
}

export function VandSessionPicker({ tab, model, models, provider, disabled, refresh }: {
  tab: ActiveSession;
  model: string;
  models: string[];
  provider?: string;
  disabled: boolean;
  refresh: () => Promise<void>;
}) {
  const { i18n } = useTranslation();
  const account = useVandProfile();
  const key = sessionKey(tab.engine, tab.sessionId, tab.workspacePath);
  const launched = useChatStore((s) => s.bySession[key]?.streaming ? s.bySession[key].requestedModel : null);
  // A project default or resumed model can run without the user opening the picker.
  useEffect(() => {
    if (!account || !launched) return;
    const storageKey = modelPreferenceKey(account.email);
    const saved = readModelPreferences(storageKey);
    if (saved.recent[0] === launched) return;
    saveModelPreferences(storageKey, { ...saved, recent: [launched, ...saved.recent.filter((id) => id !== launched)].slice(0, 12) });
  }, [account, launched]);
  const defaultSnapshot = useSyncExternalStore(watchProject, () =>
    JSON.stringify(projectRoute(tab.workspacePath, account?.email ?? "")));
  const projectDefault = JSON.parse(defaultSnapshot) as ProjectDefault;
  const select = (id: string, groupId: number | null) => {
    if (disabled || !account || !models.includes(id) || groupId !== null &&
        !modelAuthorization(account).groups.some((group) => group.id === groupId)) return;
    const next = selectVandRoute(useChatStore.getState(), tab, id, groupId);
    if (!next) return;
    const { provider, ...patch } = next;
    persistTabs(patch.openTabs, patch.active);
    useChatStore.setState(patch);
    if (tab.sessionId) {
      void ipc.rememberSessionProvider("codex", tab.sessionId, provider).catch(() => {
        useChatStore.setState({ actionError: i18n.language.startsWith("zh")
          ? "会话分组保存失败，当前窗口仍按所选分组发送。"
          : "Could not save the group. This window will use your selection." });
      });
    }
  };
  return <VandModelPicker
    model={model} models={models} groupId={routeGroup(provider)}
    routeInvalid={Boolean(provider?.startsWith("vand-group-") && routeGroup(provider) === null)}
    projectDefault={projectDefault} disabled={disabled}
    onRefresh={refresh} onSelect={select}
    onProjectDefault={(id, groupId = null) => {
      if (!account || id !== null && (!models.includes(id) || groupId !== null &&
          !modelAuthorization(account).groups.some((group) => group.id === groupId))) {
        throw new Error("Project default is unavailable for this account");
      }
      setProjectRoute(tab.workspacePath, account.email, id === null ? null : { model: id, groupId });
    }}
  />;
}
