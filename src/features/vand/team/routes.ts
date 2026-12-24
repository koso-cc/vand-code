import { invoke } from "@tauri-apps/api/core";
import { ipc } from "@/lib/ipc";
import { authorizationInvalid, type Profile } from "../billing";
import {
  buildModelOptions, modelAuthorization, offerRate, parseModelCatalog, parseModelPlaza,
  type ModelOffer,
} from "../modelPicker";
import { routeGroup } from "../sessionRouting";

export type MemberRoute = { model: string; provider: string; groupName?: string };
export type MemberUsage = {
  total: number;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  /** Estimated CNY at the launch-time plaza rate. */
  estimatedCost?: number;
};

type MemberOffer = { route: MemberRoute; scope: string; price?: ModelOffer };
export type MemberOffers = readonly MemberOffer[];

function authorizedScope(profile: Profile) {
  const { groups, requiresReauth } = modelAuthorization(profile);
  const email = profile.email.trim().toLowerCase();
  if (!email || authorizationInvalid(profile) || requiresReauth || !groups.length) return;
  const ids = groups.map(({ id }) => id).sort((a, b) => a - b);
  return { ids: new Set(ids), scope: JSON.stringify([email, profile.expires_at, ids]) };
}

/** Load selectable Codex IDs from the device catalog and group offers from the plaza. */
export async function loadOffers(profile: Profile): Promise<MemberOffers> {
  const authorization = authorizedScope(profile);
  if (!authorization) return [];
  const [catalog, groups] = await Promise.all([
    invoke<unknown>("vand_models").then(parseModelCatalog),
    invoke<unknown>("vand_plaza").then(parseModelPlaza),
  ]);
  const { ids, scope } = authorization;
  return buildModelOptions([...catalog.keys()], catalog, groups).flatMap<MemberOffer>(({ id: model, offers }) => {
    if (model.length > 512) return [];
    const explicit = new Map<number, MemberOffer>();
    for (const offer of offers) {
      const { id, name } = offer.group;
      if (!ids.has(id)) continue;
      const existing = explicit.get(id);
      if (existing) {
        existing.price = undefined;
        continue;
      }
      explicit.set(id, { route: { model, provider: "vand-group-" + id, groupName: name }, scope, price: offer });
    }
    // The catalog can include private models with no public plaza entry.
    if (offers.length && !explicit.size) return [];
    return [{ route: { model, provider: "vand-auto" }, scope }, ...explicit.values()];
  });
}

export function resolveRoute(offers: MemberOffers, profile: Profile, route: MemberRoute): MemberRoute | undefined {
  const authorization = authorizedScope(profile);
  if (!authorization) return;
  if (route.provider !== "vand-auto" && !authorization.ids.has(routeGroup(route.provider) ?? 0)) return;
  const offer = offers.find(({ scope, route: candidate }) => scope === authorization.scope &&
    candidate.model === route.model && candidate.provider === route.provider);
  return offer && { ...offer.route };
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function priceValue(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function restoreMemberUsage(value: unknown): MemberUsage | undefined {
  const usage = record(value);
  if (!usage || !count(usage.total)) return;
  const { total, input, output, cacheRead, cacheWrite, estimatedCost } = usage;
  if (!count(input) || !count(output) || !count(cacheRead) || !count(cacheWrite) ||
      input + output + cacheRead + cacheWrite !== total) return { total };
  return { total, input, output, cacheRead, cacheWrite, ...(priceValue(estimatedCost) && { estimatedCost }) };
}

function codexTotal(value: unknown): MemberUsage | undefined {
  const usage = record(value);
  if (!usage) return;
  const { input_tokens: input, output_tokens: output, cached_input_tokens: cacheRead,
    cache_write_input_tokens: cacheWrite = 0, total_tokens: reportedTotal } = usage;
  const total = reportedTotal === undefined && count(input) && count(output) ? input + output : reportedTotal;
  if (!count(total)) return;
  if (!count(input) || !count(cacheRead) || !count(cacheWrite)) return { total };
  return restoreMemberUsage({ total, input: input - cacheRead - cacheWrite, output, cacheRead, cacheWrite });
}

/** Read the first native turn in a fresh member session, even after follow-ups. */
export function parseMemberUsage(text: string): MemberUsage | undefined {
  let turnId: string | undefined;
  let usage: MemberUsage | undefined;
  for (let start = 0; start < text.length;) {
    const newline = text.indexOf("\n", start);
    const end = newline < 0 ? text.length : newline;
    const line = text.slice(start, end);
    start = end + 1;
    if (!line.includes('"task_started"') && !line.includes('"task_complete"') &&
        !line.includes('"turn_aborted"') && !line.includes('"total_token_usage"')) continue;
    let event: Record<string, unknown> | undefined;
    try { event = record(JSON.parse(line)); }
    catch { continue; } // The terminal line may still be flushing to disk.
    if (event?.type !== "event_msg") continue;
    const payload = record(event.payload);
    const data = typeof payload?.type === "string" ? payload : record(payload?.msg);
    if (!data) continue;
    const id = typeof data.turn_id === "string" ? data.turn_id : undefined;
    switch (data.type) {
      case "task_started":
        if (!id || (turnId && turnId !== id)) return;
        turnId = id;
        break;
      case "task_complete":
      case "turn_aborted":
        if (!turnId) return;
        if (id === turnId) return usage;
        break;
      case "token_count": {
        const snapshot = codexTotal(record(data.info)?.total_token_usage);
        if (!snapshot) break;
        if (!turnId && snapshot.total > 0) return;
        if (turnId && (!id || id === turnId)) usage = snapshot;
        break;
      }
    }
  }
}

/** Only fixed per-token offers can be estimated from cumulative token counts. */
export function estimateMemberCost(offers: MemberOffers, route: MemberRoute, usage: MemberUsage): number | undefined {
  if (!routeGroup(route.provider)) return;
  const offer = offers.find(({ route: candidate }) =>
    candidate.model === route.model && candidate.provider === route.provider)?.price;
  const pricing = offer?.model.pricing;
  if (!offer || pricing?.billing_mode !== "token" || pricing.intervals.length ||
      offer.model.time_pricing || offer.group.peak_rate_enabled ||
      Object.values(pricing.reasoning_effort_multipliers ?? {}).some((rate) => rate !== 1)) return;
  const rate = offerRate(offer);
  const counters = restoreMemberUsage(usage);
  if (rate === undefined || counters?.input === undefined) return;
  if (counters.cacheWrite && [pricing.cache_write_1h_price, pricing.cache_write_12h_price]
    .some((price) => price != null && price !== pricing.cache_write_price)) return;
  const parts = [
    [counters.input, pricing.input_price], [counters.output, pricing.output_price],
    [counters.cacheRead, pricing.cache_read_price], [counters.cacheWrite, pricing.cache_write_price],
  ] as const;
  let cost = 0;
  for (const [tokens, price] of parts) {
    if (tokens === 0) continue;
    if (tokens === undefined || !priceValue(price)) return;
    cost += tokens * price * rate;
  }
  return priceValue(cost) ? cost : undefined;
}

/** Read the new local session on settlement. Replace a prior snapshot with the result. */
export async function loadMemberUsage(
  sessionId: string, workspacePath: string, offers: MemberOffers | undefined, route: MemberRoute,
): Promise<MemberUsage | undefined> {
  for (const wait of [0, 250, 750, 1500]) {
    if (wait) await new Promise<void>((resolve) => setTimeout(resolve, wait));
    let usage: MemberUsage | undefined;
    try {
      const { text } = await ipc.readSessionFile("codex", sessionId, workspacePath);
      usage = parseMemberUsage(text);
    } catch {
      // Session indexing and the transcript flush can lag the terminal event.
      continue;
    }
    if (!usage) continue;
    const estimatedCost = estimateMemberCost(offers ?? [], route, usage);
    return estimatedCost === undefined ? usage : { ...usage, estimatedCost };
  }
}
