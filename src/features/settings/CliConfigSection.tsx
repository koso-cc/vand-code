import { useTranslation } from "react-i18next";
import { ipc } from "@/lib/ipc";
import type { EngineId } from "./providers";
import { CliConfigBody } from "./CliConfigBody";
import { CliDeleteConfirm, CliProviderDialog } from "./CliConfigDialogs";
import { CliOfficialEditDialog } from "./CliOfficialEditDialog";
import { useCliConfig } from "./useCliConfig";
import { useVandProfile } from "@/features/vand/VandAccount";
import { SettingsCard, SettingsRow } from "@/components/application/settings/settings-rows";
import { Switch } from "@/components/base/switch/switch";
import "@/features/vand/copy";

/**
 * One CLI's page under the CLI 管理 nav group — the BoardUI ai-chat "Tools"
 * template language:
 *   引擎设置 card (enable switch)
 *   → 官方配置 / auth / 供应商渠道 under one disabled-overlay wrapper
 *   → empty state.
 *
 * State and mutations live in useCliConfig; the loaded UI is CliConfigBody
 * and the dialogs are CliConfigDialogs.
 */
export function CliConfigSection({ engine }: { engine: EngineId }) {
  const vandProfile = useVandProfile();
  const { t: tv } = useTranslation("vand");
  const cli = useCliConfig(engine);
  const { t, config, error, notice } = cli;

  if (vandProfile && engine === "codex") {
    const { enabled, busy, mutate } = cli;
    return (
      <div className="flex w-full flex-col gap-6">
        {error && (
          <p role="alert" className="text-body-regular text-text-error-primary">
            {t("common.error")}: {error}
          </p>
        )}
        <p className="px-3 text-body-2-regular text-text-secondary">
          {tv("managedCodexDesc")}
        </p>
        <SettingsCard>
          <SettingsRow
            label={tv("managedCodexTitle")}
            description={tv("managedCodexRuntimeHint")}
          >
            <Switch
              size="sm"
              aria-label={tv("managedCodexTitle")}
              isSelected={enabled}
              isDisabled={busy}
              onChange={(next) => void mutate(() => ipc.setEngineEnabled(engine, next))}
            />
          </SettingsRow>
          <SettingsRow
            label={tv("managedCodexGateway")}
            description="https://text-api.vand.app/v1"
          >
            <span className="text-caption-1-medium text-text-tertiary">
              {vandProfile.email}
            </span>
          </SettingsRow>
          <SettingsRow
            label={tv("managedCodexRouting")}
            description={tv("managedCodexRoutingHint")}
          >
            <span className="text-caption-1-medium text-text-tertiary">
              {vandProfile.group_name}
            </span>
          </SettingsRow>
        </SettingsCard>
      </div>
    );
  }

  return (
    <div className="flex w-full flex-col gap-6">
      {error && (
        <p role="alert" className="text-body-regular text-text-error-primary">
          {t("common.error")}: {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-body-regular text-text-secondary">
          {notice}
        </p>
      )}
      {!config && !error && (
        <p className="text-body-regular text-text-tertiary">{t("common.loading")}</p>
      )}
      {config && <CliConfigBody cli={cli} />}
      <CliProviderDialog cli={cli} />
      <CliOfficialEditDialog cli={cli} />
      <CliDeleteConfirm cli={cli} />
    </div>
  );
}
