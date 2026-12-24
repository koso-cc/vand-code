import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { useUpdateStore } from "./store";

/** A release notice opens the review screen, never an installer. */
export function UpdateToast() {
  const { t } = useTranslation("vand");
  const location = useLocation();
  const navigate = useNavigate();
  const [hiddenVersion, hide] = useState<string>();
  const version = useUpdateStore((state) => state.stage === "available" ? state.version : undefined);
  if (!version || version === hiddenVersion || location.pathname === "/settings") return null;
  return <aside role="status" className="fixed right-4 bottom-4 z-105 flex max-w-[95vw] items-center gap-3 rounded-xl border border-separator-border bg-background-primary-default px-4 py-3 text-body-medium text-text-primary shadow-xl">
    <span>{t("newRelease", { version })}</span>
    <button type="button" className="cursor-pointer underline underline-offset-4" onClick={() => {
      hide(version);
      navigate("/settings?page=update");
    }}>{t("reviewRelease")}</button>
    <button type="button" className="cursor-pointer p-1" aria-label={t("close")} onClick={() => hide(version)}><X size={16}/></button>
  </aside>;
}
