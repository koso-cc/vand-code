import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import Check from "lucide-react/dist/esm/icons/check";
import Copy from "lucide-react/dist/esm/icons/copy";
import ExternalLink from "lucide-react/dist/esm/icons/external-link";
import RefreshCw from "lucide-react/dist/esm/icons/refresh-cw";
import TriangleAlert from "lucide-react/dist/esm/icons/triangle-alert";
import { ActionFeedbackIcon, useActionFeedback } from "@/components/base/action-feedback";
import { Button } from "@/components/base/buttons/button";
import {
  SettingsCard,
  SettingsRow,
  SettingsSectionLabel,
} from "@/components/application/settings/settings-rows";
import { getAppVersion } from "@/lib/platform";
import { useCopied } from "@/hooks/use-copied";
import { useUpdateStore, type UpdateRelease, type UpdateStage } from "@/features/update/store";
import { formatFileSize } from "@/utils/image-meta";

const STATUS_KEYS: Partial<Record<UpdateStage, string>> = {
  idle: "settings.updateIdle",
  checking: "settings.updateChecking",
  available: "settings.updateAvailable",
  unpublished: "settings.updateNoDownload",
  latest: "settings.updateLatest",
  error: "settings.updateError",
};

function ReleaseDetails({ release }: { release: UpdateRelease }) {
  const { t } = useTranslation();
  const { copied, copy } = useCopied();
  const copyLabel = copied ? t("common.copied") : t("settings.updateCopySha");

  return (
    <div className="flex min-w-0 flex-col gap-4 border-t border-separator-border py-4 pr-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="text-body-medium text-text-primary">
          {t("settings.updateReleaseNotes", { version: release.version })}
        </p>
        {release.size > 0 && (
          <span className="text-body-2-regular tabular-nums text-text-secondary">
            {formatFileSize(release.size)}
          </span>
        )}
      </div>
      {!release.signed && (
        <p role="note" className="flex items-start gap-2 text-body-2-regular text-text-primary">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {t("settings.updateUnsigned")}
        </p>
      )}
      {release.notes.length > 0 ? (
        <ul className="flex list-disc flex-col gap-1.5 pl-4 text-body-2-regular text-text-secondary marker:text-text-tertiary">
          {release.notes.map((note, index) => (
            <li key={index} className="whitespace-pre-wrap break-words">{note}</li>
          ))}
        </ul>
      ) : (
        <p className="text-body-2-regular text-text-secondary">{t("settings.updateNotesEmpty")}</p>
      )}
      {release.sha256 && (
        <div className="min-w-0 rounded-xl bg-background-tertiary-default px-3 py-2.5">
          <div className="mb-1 flex items-center justify-between gap-2">
            <p className="text-caption-1-semibold text-text-secondary">SHA-256</p>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              iconOnly
              leadingIcon={copied ? Check : Copy}
              aria-label={copyLabel}
              title={copyLabel}
              onClick={() => copy(release.sha256)}
            />
          </div>
          <code className="block select-all break-all font-mono text-body-2-regular leading-relaxed text-text-primary">
            {release.sha256}
          </code>
          <p className="mt-2 text-body-2-regular text-text-secondary">{t("settings.updateVerifySha")}</p>
        </div>
      )}
    </div>
  );
}

/** Read-only release discovery initiated from the version settings. */
export function UpdateSection() {
  const { t, i18n } = useTranslation();
  const [version, setVersion] = useState<string | null>();
  const stage = useUpdateStore((state) => state.stage);
  const release = useUpdateStore((state) => state.release);
  const lastSuccessfulCheckAt = useUpdateStore((state) => state.lastSuccessfulCheckAt);
  const downloadError = useUpdateStore((state) => state.downloadError);
  const isOpeningDownload = useUpdateStore((state) => state.isOpeningDownload);
  const checkForUpdates = useUpdateStore((state) => state.checkForUpdates);
  const openDownloadPage = useUpdateStore((state) => state.openDownloadPage);
  const checkAction = useActionFeedback({ spin: true });
  const checking = stage === "checking";
  const canDownload = stage === "available" && release?.published && release.newer;

  let installedVersion = t("settings.updateVersionUnavailable");
  if (version === undefined) installedVersion = "…";
  if (version) installedVersion = `v${version}`;

  useEffect(() => {
    let cancelled = false;
    getAppVersion()
      .then((value) => {
        if (!cancelled) setVersion(value);
      })
      .catch(() => {
        if (!cancelled) setVersion(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      <SettingsSectionLabel>{t("settings.checkUpdates")}</SettingsSectionLabel>
      <SettingsCard>
        <SettingsRow
          anchor="appVersion"
          label="V& Code"
          description={t("settings.aboutDesc")}
        >
          <span className="shrink-0 rounded-lg bg-background-tertiary-default px-2.5 py-1 font-mono text-body-2-regular text-text-primary">
            {installedVersion}
          </span>
        </SettingsRow>
        <div className="flex flex-col gap-3 py-4 pr-3">
          <div role={stage === "error" ? "alert" : "status"} aria-atomic="true">
            <p className={stage === "error" ? "text-body-regular text-text-error-primary" : "text-body-regular text-text-primary"}>
              {t(STATUS_KEYS[stage] ?? "settings.updateIdle", { version: release?.version })}
            </p>
            {lastSuccessfulCheckAt !== null && (
              <p className="mt-1 text-body-2-regular text-text-tertiary">
                {t("settings.updateLastChecked", {
                  time: new Date(lastSuccessfulCheckAt).toLocaleString(i18n.language),
                })}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="small"
              variant="secondary"
              disabled={checking}
              aria-busy={checking}
              onClick={() => void checkAction.start(
                checkForUpdates,
                () => useUpdateStore.getState().stage === "error",
              )}
            >
              <ActionFeedbackIcon icon={RefreshCw} feedback={checkAction.feedback} spin />
              {stage === "error" ? t("settings.updateRetry") : t("settings.updateCheckNow")}
            </Button>
            {canDownload && (
              <Button
                type="button"
                size="small"
                variant="primary"
                trailingIcon={ExternalLink}
                disabled={isOpeningDownload}
                onClick={() => void openDownloadPage()}
              >
                {t("settings.updateNow")}
              </Button>
            )}
          </div>
          {canDownload && (
            <p className="text-body-2-regular text-text-secondary">{t("settings.updateManualDownload")}</p>
          )}
          {downloadError && (
            <p role="alert" className="text-body-2-regular text-text-error-primary">
              {t("settings.updateOpenDownloadFailed")}
            </p>
          )}
        </div>
        {release?.published && <ReleaseDetails key={`${release.version}:${release.sha256}`} release={release} />}
      </SettingsCard>
    </div>
  );
}
