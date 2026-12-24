import { readStoredJson, writeStored } from "@/lib/storage";
import type { Profile } from "./billing";

type PriceValue = number | null;
const priceFields = ["input_price", "output_price", "cache_read_price", "cache_write_price",
  "cache_write_1h_price", "cache_write_12h_price", "image_input_price", "image_output_price",
  "per_request_price"] as const;
export type PriceField = typeof priceFields[number];
export type ModelPrices = Partial<Record<PriceField, PriceValue>>;
export type ModelPriceTier = ModelPrices & {
  min_tokens: number;
  max_tokens: number | null;
  tier_label?: string;
  input_multiplier?: number;
  output_multiplier?: number;
  cache_read_multiplier?: number;
  cache_write_multiplier?: number;
};
export type PlazaModel = {
  name: string;
  platform: string;
  note?: string;
  pricing: (ModelPrices & {
    billing_mode: string;
    intervals: ModelPriceTier[];
    reasoning_effort_multipliers?: Record<string, number>;
  }) | null;
  image_cache_read_price?: number;
  long_context_basis?: string;
  time_pricing?: {
    timezone: string;
    weekdays_only: boolean;
    periods: { start_time: string; end_time: string; multiplier: number }[];
  };
};
export type PlazaGroup = {
  id: number;
  name: string;
  description: string;
  rate_multiplier?: number;
  user_rate_multiplier?: number;
  image_rate_independent: boolean;
  image_rate_multiplier?: number;
  video_rate_independent: boolean;
  video_rate_multiplier?: number;
  peak_rate_enabled: boolean;
  peak_start: string;
  peak_end: string;
  peak_rate_multiplier?: number;
  models: PlazaModel[];
};
export type ModelMetadata = {
  id: string;
  name: string;
  description: string;
  provider: string;
  modalities: string[];
  reasoning: boolean;
  tools: boolean;
  search: boolean;
  context?: number;
};
export type ModelOffer = { group: PlazaGroup; model: PlazaModel };
export type ModelPreferences = { favorites: string[]; recent: string[] };
export const emptyModelPreferences: ModelPreferences = { favorites: [], recent: [] };
export const modelPreferencesEvent = "vand-model-preferences";

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function amount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function prices(value: unknown): ModelPrices {
  const source = record(value);
  return Object.fromEntries(priceFields.map((field) => [field, amount(source[field]) ?? null]));
}

function priceTiers(value: unknown): ModelPriceTier[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    const source = record(item);
    return {
      ...prices(source), min_tokens: amount(source.min_tokens) ?? 0,
      max_tokens: amount(source.max_tokens) ?? null, tier_label: text(source.tier_label),
      input_multiplier: amount(source.input_multiplier), output_multiplier: amount(source.output_multiplier),
      cache_read_multiplier: amount(source.cache_read_multiplier),
      cache_write_multiplier: amount(source.cache_write_multiplier),
    };
  }).sort((a, b) => a.min_tokens - b.min_tokens);
}

function parsePlazaModel(value: unknown): PlazaModel | null {
  const source = record(value);
  if (!text(source.name)) return null;
  const pricing = record(source.pricing);
  const time = record(source.time_pricing);
  const periods = Array.isArray(time.periods) ? time.periods.map(record).filter((period) =>
    text(period.start_time) && text(period.end_time) && amount(period.multiplier) !== undefined,
  ).map((period) => ({
    start_time: text(period.start_time), end_time: text(period.end_time),
    multiplier: amount(period.multiplier)!,
  })) : [];
  const effortRates = Object.fromEntries(Object.entries(record(pricing.reasoning_effort_multipliers))
    .filter((entry): entry is [string, number] => amount(entry[1]) !== undefined));
  return {
    name: text(source.name), platform: text(source.platform), note: text(source.note),
    pricing: source.pricing == null ? null : {
      ...prices(pricing), billing_mode: text(pricing.billing_mode) || "token",
      intervals: priceTiers(pricing.intervals), reasoning_effort_multipliers: effortRates,
    },
    image_cache_read_price: amount(source.image_cache_read_price),
    long_context_basis: text(source.long_context_basis),
    time_pricing: periods.length ? {
      timezone: text(time.timezone), weekdays_only: time.weekdays_only === true, periods,
    } : undefined,
  };
}

/** IPC returns the model-plaza data object, with prices in the website's units. */
export function parseModelPlaza(value: unknown): PlazaGroup[] {
  const source = record(value);
  if (!Array.isArray(source.groups)) throw new Error("Invalid model plaza");
  const seen = new Set<number>();
  return source.groups.flatMap((item) => {
    const group = record(item);
    const id = amount(group.id);
    if (!id || !Number.isSafeInteger(id) || seen.has(id) || !text(group.name) || !Array.isArray(group.models)) return [];
    seen.add(id);
    return [{
      id, name: text(group.name), description: text(group.description),
      rate_multiplier: amount(group.rate_multiplier), user_rate_multiplier: amount(group.user_rate_multiplier),
      image_rate_independent: group.image_rate_independent === true,
      image_rate_multiplier: amount(group.image_rate_multiplier),
      video_rate_independent: group.video_rate_independent === true,
      video_rate_multiplier: amount(group.video_rate_multiplier),
      peak_rate_enabled: group.peak_rate_enabled === true,
      peak_start: text(group.peak_start), peak_end: text(group.peak_end),
      peak_rate_multiplier: amount(group.peak_rate_multiplier),
      models: group.models.map(parsePlazaModel).filter((model): model is PlazaModel => model !== null),
    }];
  });
}

/** Codex manifests use models[].slug. Older OpenAI lists use data[].id. */
export function parseModelCatalog(value: unknown): Map<string, ModelMetadata> {
  const source = record(value);
  const models = source.models ?? source.data;
  if (!Array.isArray(models)) throw new Error("Invalid model catalog");
  const metadata = new Map<string, ModelMetadata>();
  for (const item of models) {
    const model = record(item);
    const id = text(model.slug) || text(model.id);
    if (!id) continue;
    const levels = Array.isArray(model.supported_reasoning_levels) ? model.supported_reasoning_levels : [];
    const reasoning = levels.some((level) => {
      const effort = text(record(level).effort) || text(level);
      return Boolean(effort && effort !== "none" && effort !== "off");
    });
    metadata.set(id, {
      id, name: text(model.display_name) || id, description: text(model.description),
      provider: text(model.owned_by) || text(model.provider),
      modalities: strings(model.input_modalities),
      reasoning: model.reasoning === true || reasoning,
      tools: model.supports_tools === true || model.supports_tool_calls === true || model.supports_parallel_tool_calls === true,
      search: model.supports_search_tool === true,
      context: amount(model.context_window) || amount(model.max_context_window),
    });
  }
  return metadata;
}

export function modelAuthorization(profile: Profile | null) {
  if (!profile) return { groups: [] as { id: number; name: string }[], requiresReauth: false };
  const ids = profile.group_ids ?? [];
  const names = profile.group_names ?? [];
  if (ids.length) {
    if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0) || new Set(ids).size !== ids.length) {
      return { groups: [], requiresReauth: true };
    }
    return { groups: ids.map((id, index) => ({ id, name: names[index] || String(id) })), requiresReauth: false };
  }
  if (names.length || /^\s*(多分组|multi[ -]?group)/i.test(profile.group_name)) {
    return { groups: [], requiresReauth: true };
  }
  const valid = Number.isSafeInteger(profile.group_id) && profile.group_id > 0;
  return {
    groups: valid ? [{ id: profile.group_id, name: profile.group_name }] : [],
    requiresReauth: !valid,
  };
}

const manufacturers = [
  { name: "OpenAI", aliases: "openai chatgpt gpt o1 o3 o4", pattern: /^(?:gpt(?:-|\d)|chatgpt|codex|o[1-9](?:-|$))/i },
  { name: "Anthropic", aliases: "anthropic claude 克劳德", pattern: /^claude/i },
  { name: "Google", aliases: "google gemini 谷歌", pattern: /^(?:gemini|nano-banana)/i },
  { name: "DeepSeek", aliases: "deepseek 深度求索", pattern: /^deepseek/i },
  { name: "Alibaba", aliases: "alibaba qwen 通义 千问 阿里", pattern: /^qwen/i },
  { name: "Zhipu", aliases: "zhipu z.ai glm 智谱", pattern: /^glm/i },
  { name: "Moonshot", aliases: "moonshot kimi 月之暗面", pattern: /^(?:kimi|moonshot)/i },
  { name: "xAI", aliases: "xai grok", pattern: /^grok/i },
  { name: "Xiaomi", aliases: "xiaomi mimo 小米", pattern: /^mimo/i },
  { name: "Tencent", aliases: "tencent hunyuan 腾讯 混元", pattern: /^(?:hunyuan|hy\d)/i },
  { name: "ByteDance", aliases: "bytedance doubao seedance 字节 豆包", pattern: /^(?:doubao|seedance|seed-)/i },
  { name: "MiniMax", aliases: "minimax 海螺", pattern: /^(?:minimax|abab)/i },
  { name: "Mistral", aliases: "mistral codestral", pattern: /^(?:mistral|codestral|devstral|magistral)/i },
  { name: "Meta", aliases: "meta llama", pattern: /^llama/i },
];

export function modelManufacturer(id: string, provider = "") {
  const name = id.slice(id.lastIndexOf("/") + 1).replace(/^(?:\[[^\]]+\]|【[^】]+】)/, "");
  return manufacturers.find((vendor) => vendor.pattern.test(name))
    ?? manufacturers.find((vendor) => vendor.name.toLowerCase() === provider.toLowerCase())
    ?? { name: provider || "other", aliases: provider, pattern: /$^/ };
}

export function buildModelOptions(ids: string[], catalog: Map<string, ModelMetadata>, groups: PlazaGroup[]) {
  const offers = new Map<string, ModelOffer[]>();
  for (const group of groups) {
    for (const model of group.models) {
      const list = offers.get(model.name) ?? [];
      list.push({ group, model });
      offers.set(model.name, list);
    }
  }
  // Discovery props are authoritative. Plaza and metadata never add IDs.
  return [...new Set(ids.filter((id) => typeof id === "string" && id.trim()))].map((id) => ({
    id, metadata: catalog.get(id), vendor: modelManufacturer(id, catalog.get(id)?.provider),
    offers: offers.get(id) ?? [],
  }));
}
export type ModelOption = ReturnType<typeof buildModelOptions>[number];

export function matchesModel(option: ModelOption, query: string, capabilityText = "") {
  const haystack = [option.id, option.metadata?.name, option.metadata?.description,
    option.vendor.name, option.vendor.aliases, capabilityText,
    ...option.offers.flatMap(({ group }) => [group.name, group.description])].join(" ").toLocaleLowerCase();
  return query.trim().toLocaleLowerCase().split(/\s+/).every((word) => haystack.includes(word));
}

export function offerRate({ group, model }: ModelOffer): number | undefined {
  const mode = model.pricing?.billing_mode;
  if (mode === "image" && group.image_rate_independent) return group.image_rate_multiplier;
  if (mode === "video" && group.video_rate_independent) return group.video_rate_multiplier;
  return group.user_rate_multiplier ?? group.rate_multiplier;
}

export function resolvedModelPrices(model: PlazaModel): (ModelPrices & { label: string })[] {
  const base = model.pricing;
  if (!base) return [];
  if (!base.intervals.length) return [{ ...base, label: "" }];
  return base.intervals.map((tier) => {
    const values = { ...prices(base), ...tier };
    for (const field of ["input", "output", "cache_read", "cache_write"] as const) {
      const key = `${field}_price` as const;
      const factor = tier[`${field}_multiplier`];
      values[key] = tier[key] ?? (base[key] == null ? null : base[key]! * (factor ?? 1));
    }
    const cachePrice = (fallback: number | null | undefined) =>
      fallback == null ? null : fallback * (tier.cache_write_multiplier ?? 1);
    values.cache_write_1h_price = tier.cache_write_1h_price ?? tier.cache_write_price ?? cachePrice(base.cache_write_1h_price);
    values.cache_write_12h_price = tier.cache_write_12h_price ?? (base.cache_write_12h_price == null
      ? null : tier.cache_write_price ?? cachePrice(base.cache_write_12h_price));
    values.image_input_price = tier.image_input_price ?? base.image_input_price;
    values.image_output_price = tier.image_output_price ?? base.image_output_price;
    values.per_request_price = tier.per_request_price ?? base.per_request_price;
    return {
      ...values, label: tier.tier_label || `${tier.min_tokens.toLocaleString("en-US")}–${tier.max_tokens?.toLocaleString("en-US") ?? "∞"}`,
    };
  });
}

export function paidModelPrice(offer: ModelOffer, value: number | null | undefined) {
  const rate = offerRate(offer);
  if (value == null || rate === undefined) return undefined;
  const scale = offer.model.pricing?.billing_mode === "token" ? 1_000_000 : 1;
  const price = value * rate * scale;
  return Number.isFinite(price) && price >= 0 ? price : undefined;
}

export function formatModelPrice(values: (number | null | undefined)[]): string {
  const known = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0);
  if (!known.length) return "—";
  const format = (value: number) => value > 0 && value < 0.0001 ? "< ¥0.0001" :
    "¥" + value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  const low = Math.min(...known);
  const high = Math.max(...known);
  return low === high ? format(low) : `${format(low)}–${format(high)}`;
}

export function modelPreferenceKey(email: string) {
  return "vand.models.v1." + encodeURIComponent(email.toLowerCase());
}

export function readModelPreferences(key: string, fallback = emptyModelPreferences): ModelPreferences {
  return readStoredJson(key, (value) => {
    const source = record(value);
    const unique = (items: unknown, limit: number) => [...new Set(strings(items).filter((id) => id.trim() && id.length <= 512))].slice(0, limit);
    return { favorites: unique(source.favorites, 200), recent: unique(source.recent, 12) };
  }) ?? fallback;
}

export function saveModelPreferences(key: string, preferences: ModelPreferences) {
  writeStored(key, JSON.stringify(preferences));
  window.dispatchEvent(new CustomEvent(modelPreferencesEvent, { detail: key }));
}
