import { useId } from "react";
import { useTranslation } from "react-i18next";
import i18n from "@/lib/i18n";
import { formatModelPrice } from "../modelPicker";
import { routeGroup } from "../sessionRouting";
import { restoreMemberUsage, type MemberOffers, type MemberRoute, type MemberUsage } from "./routes";

const labels = {
  route: ["成员 {{n}} 模型和分组", "Model and group for member {{n}}", "멤버 {{n}} 모델 및 그룹"],
  inherit: ["沿用主会话", "Use parent session route", "상위 세션 설정 사용"],
  auto: ["自动分组", "Auto routing", "자동 그룹"],
  group: ["分组 {{id}}", "Group {{id}}", "그룹 {{id}}"],
  unavailable: ["当前不可用", "Unavailable", "사용할 수 없음"],
  totals: ["协作用量和费用", "Team usage and cost", "협업 사용량 및 비용"],
  member: ["成员 {{n}}", "Member {{n}}", "멤버 {{n}}"],
  members: ["成员", "Member", "멤버"],
  tokens: ["累计 Token", "Total tokens", "누적 토큰"],
  cost: ["费用估算", "Estimated cost", "예상 비용"],
  missing: ["暂无数据", "No data yet", "아직 데이터 없음"],
  unpriced: ["无法估算", "Unavailable", "예상할 수 없음"],
  total: ["团队合计", "Team total", "협업 합계"],
  partial: ["{{value}}（{{known}}/{{total}} 位）", "{{value}} ({{known}} of {{total}})", "{{value}} ({{total}}명 중 {{known}}명)"],
};

const namespace = "vandTeamRoutes";
for (const [index, language] of ["zh", "en", "ko"].entries()) {
  const copy = Object.fromEntries(Object.entries(labels).map(([key, texts]) => [key, texts[index]]));
  i18n.addResourceBundle(language, namespace, copy, true, true);
}

function selectionKey({ model, provider }: MemberRoute) {
  return JSON.stringify([provider, model]);
}

export function MemberPicker({ offers, route, onChange, disabled, index }: {
  offers: MemberOffers;
  route?: MemberRoute;
  onChange: (route?: MemberRoute) => void;
  disabled: boolean;
  /** Zero-based index of the member in the team. */
  index: number;
}) {
  const { t } = useTranslation(namespace);
  const id = useId();
  const selected = route ? selectionKey(route) : "";
  const unavailable = route && !offers.some((offer) => selectionKey(offer.route) === selected);
  const optionLabel = ({ model, provider, groupName }: MemberRoute) => [model,
    provider === "vand-auto" ? t("auto") : groupName || t("group", { id: routeGroup(provider) ?? provider }),
  ].join(" · ");
  return <label htmlFor={id} className="grid min-w-0 gap-1">
    <span className="text-caption-1-regular text-text-secondary">{t("route", { n: index + 1 })}</span>
    <select id={id} value={selected} disabled={disabled}
      className="min-w-0 rounded-lg border border-border-button-default bg-background-primary-default px-2 py-1.5 text-body-2-medium text-text-primary focus-visible:outline-2 focus-visible:outline-border-focus-ring"
      onChange={(event) => {
        const value = event.currentTarget.value;
        if (!value) onChange();
        else {
          const offer = offers.find((candidate) => selectionKey(candidate.route) === value);
          if (offer) onChange({ ...offer.route });
        }
      }}>
      <option value="">{t("inherit")}</option>
      {unavailable && <option value={selected} disabled>{optionLabel(route)} · {t("unavailable")}</option>}
      {offers.map(({ route }) => <option key={selectionKey(route)} value={selectionKey(route)}>
        {optionLabel(route)}
      </option>)}
    </select>
  </label>;
}

export function TeamTotals({ rows }: { rows: Array<{ usage?: MemberUsage; model?: string; provider?: string }> }) {
  const { t, i18n: language } = useTranslation(namespace);
  if (!rows.length) return null;
  const tokens = new Intl.NumberFormat(language.resolvedLanguage || language.language);
  const members = rows.map(({ usage, model, provider }) => {
    const snapshot = restoreMemberUsage(usage);
    return { tokens: snapshot?.total, cost: provider === "vand-auto" ? undefined : snapshot?.estimatedCost, model, provider };
  });
  const tokenCount = members.filter((row) => row.tokens !== undefined).length;
  const costCount = members.filter((row) => row.cost !== undefined).length;
  const totalTokens = members.reduce((sum, row) => sum + (row.tokens ?? 0), 0);
  const totalCost = members.reduce((sum, row) => sum + (row.cost ?? 0), 0);
  const subtotal = (value: string, known: number) => known === rows.length ? value :
    t("partial", { value, known, total: rows.length });
  const metric = "py-1 ps-2 text-end tabular-nums";
  return <table className="w-full text-caption-1-regular text-text-secondary">
    <caption className="pb-1 text-start text-body-2-medium text-text-primary">{t("totals")}</caption>
    <thead>
      <tr className="border-b border-border-button-default">
        <th scope="col" className="py-1 text-start">{t("members")}</th>
        <th scope="col" className={metric}>{t("tokens")}</th>
        <th scope="col" className={metric}>{t("cost")}</th>
      </tr>
    </thead>
    <tbody>
      {members.map((row, index) => {
        const groupId = routeGroup(row.provider);
        const group = row.provider === "vand-auto" ? t("auto") : groupId ? t("group", { id: groupId }) : undefined;
        return <tr key={index}>
          <th scope="row" className="py-1 text-start font-normal">
            {t("member", { n: index + 1 })}
            {row.model && <span className="block [overflow-wrap:anywhere]">
              {[row.model, group].filter(Boolean).join(" · ")}
            </span>}
          </th>
          <td className={metric}>{row.tokens === undefined ? t("missing") : tokens.format(row.tokens)}</td>
          <td className={metric}>{row.cost === undefined ? t(row.tokens === undefined ? "missing" : "unpriced") : formatModelPrice([row.cost])}
          </td>
        </tr>;
      })}
    </tbody>
    <tfoot>
      <tr className="border-t border-border-button-default text-text-primary">
        <th scope="row" className="py-1 text-start">{t("total")}</th>
        <td className={metric}>{tokenCount ? subtotal(tokens.format(totalTokens), tokenCount) : t("missing")}</td>
        <td className={metric}>{costCount ? subtotal(formatModelPrice([totalCost]), costCount) :
          t(tokenCount ? "unpriced" : "missing")}</td>
      </tr>
    </tfoot>
  </table>;
}
