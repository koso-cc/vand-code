import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/base/buttons/button";
import { SettingsRow } from "@/components/application/settings/settings-rows";
import {
  getNotificationPermissionStatus,
  sendTestNotification,
  type NotificationPermissionStatus,
  type TestNotificationResult,
} from "@/lib/notifications";
import "./notifications.copy";

type Action = "checking" | "testing";

export function NotificationSettings({ enabled }: { enabled: boolean }) {
  const { t } = useTranslation("vandNotifications");
  const [permission, setPermission] = useState<NotificationPermissionStatus | null>(null);
  const [action, setAction] = useState<Action | null>("checking");
  const [result, setResult] = useState<TestNotificationResult["result"] | null>(null);
  const running = useRef(true);

  useEffect(() => {
    let cancelled = false;
    void getNotificationPermissionStatus().then((status) => {
      if (cancelled) return;
      setPermission(status);
      setAction(null);
      running.current = false;
    });
    return () => { cancelled = true; };
  }, []);

  async function run(next: Action) {
    if (running.current || (next === "testing" && !enabled)) return;
    running.current = true;
    setAction(next);
    setResult(null);
    try {
      if (next === "checking") {
        setPermission(await getNotificationPermissionStatus());
      } else {
        const test = await sendTestNotification();
        setPermission(test.permission);
        setResult(test.result);
      }
    } finally {
      setAction(null);
      running.current = false;
    }
  }

  const permissionText = t(action === "checking" ? "checking" : permission ?? "unavailable");
  return (
    <>
      <SettingsRow
        label={t("permissionLabel")}
        description={permissionText}
        labelAdornment={<span className="sr-only" role="status">{permissionText}</span>}
      >
        <Button type="button" variant="secondary" size="small" disabled={action !== null} onClick={() => void run("checking")}>
          {t("checkPermission")}
        </Button>
      </SettingsRow>
      <SettingsRow label={t("testLabel")} description={t(enabled ? "testHint" : "testDisabled")}>
        <Button type="button" variant="secondary" size="small" disabled={!enabled || action !== null} onClick={() => void run("testing")}>
          {t(action === "testing" ? "testing" : "testAction")}
        </Button>
      </SettingsRow>
      <div role="status" className="text-body-2-regular text-text-secondary empty:hidden py-2.5 pr-2.5">
        {result && t(result === "failed" ? "failedToPost" : result)}
      </div>
    </>
  );
}
