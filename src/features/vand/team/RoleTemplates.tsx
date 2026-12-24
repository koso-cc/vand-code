import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/base/buttons/button";
import { roles, type Role } from "./team";
import "./team.copy";

export function appendTemplate(prompt: string, template: string) {
  if (!template.trim() || prompt.includes(template)) return null;
  const result = prompt.trim() ? prompt + "\n\n" + template : template;
  return result.length <= 3000 ? result : null;
}

export function MemberTemplate({ role, prompt, disabled, onApply }: {
  role: Role; prompt: string; disabled: boolean; onApply: (value: string) => void;
}) {
  const { t } = useTranslation("vandTeam");
  const template = t("preset_" + role);
  const next = appendTemplate(prompt, template);
  return <Button variant="secondary" size="xs" disabled={disabled || !next}
    title={next ? template : t("presetBlocked")}
    onClick={() => { if (next) onApply(next); }}>{t("applyPreset")}</Button>;
}

export function RoleTemplates({ onInsert }: { onInsert: (value: string) => void }) {
  const { t } = useTranslation("vandTeam");
  const [role, setRole] = useState<Role>("frontend");
  const [edits, setEdits] = useState<Partial<Record<Role, string>>>({});
  const prompt = edits[role] ?? t("preset_" + role);
  return <>
    <div className="flex flex-wrap gap-2">
      {roles.map(id => <Button key={id} size="small" variant={id === role ? "primary" : "secondary"}
        aria-pressed={id === role} onClick={() => setRole(id)}>{t(id)}</Button>)}
    </div>
    <label className="block">{t("presetHelp")}
      <textarea className="vt-input mt-2" rows={5} maxLength={3000} value={prompt}
        onChange={e => setEdits({ ...edits, [role]: e.target.value })} />
    </label>
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="secondary" size="small" disabled={edits[role] === undefined}
        onClick={() => setEdits({ ...edits, [role]: undefined })}>{t("resetPreset")}</Button>
      <Button variant="primary" size="small" disabled={!prompt.trim()}
        onClick={() => onInsert(t(role) + " · " + prompt.trim())}>{t("vandTools:insert")}</Button>
    </div>
  </>;
}
