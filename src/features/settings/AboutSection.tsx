import { useTranslation } from "react-i18next";
import ExternalLink from "lucide-react/dist/esm/icons/external-link";
import { Button } from "@/components/base/buttons/button";
import {
  SettingsCard,
  SettingsRow,
  SettingsSectionLabel,
} from "@/components/application/settings/settings-rows";
import { VAND_CODE_REPOSITORY_URL, VAND_DOWNLOAD_URL, VAND_HOME_URL } from "@/features/vand/links";
import { openExternal } from "@/lib/platform";

/** About page with V& Code identity and the original license attribution. */
export function AboutSection() {
  const { t } = useTranslation();

  return (
    <div className="flex w-full flex-col gap-2">
      <SettingsSectionLabel>{t("settings.about")}</SettingsSectionLabel>
      <SettingsCard>
        <SettingsRow
          label={t("common.appTitle")}
          description={t("settings.aboutDesc")}
        />
        <div className="flex flex-wrap gap-2 py-3 pr-3">
          <Button size="small" variant="primary" trailingIcon={ExternalLink} onClick={() => openExternal(VAND_HOME_URL)}>
            {t("settings.aboutWebsite")}
          </Button>
          <Button size="small" variant="secondary" trailingIcon={ExternalLink} onClick={() => openExternal(VAND_DOWNLOAD_URL)}>
            {t("settings.updateNow")}
          </Button>
          <Button size="small" variant="secondary" trailingIcon={ExternalLink} onClick={() => openExternal(VAND_CODE_REPOSITORY_URL)}>
            {t("settings.aboutRepository")}
          </Button>
        </div>
        <SettingsRow
          label={t("settings.license")}
          description={t("settings.licenseAttribution")}
        />
      </SettingsCard>
    </div>
  );
}
