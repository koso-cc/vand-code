import { authorizationInvalid, type Profile } from "../billing";
import { modelAuthorization, parseModelPlaza, type PlazaGroup, type PlazaModel } from "../modelPicker";
import { catalogKind, mediaCapabilities, seedanceCapabilities } from "./catalog-capabilities";
import { videoWorkflow, type VideoRequestFields, type VideoWorkflow } from "./video-options";

export type MediaKind = "image" | "video" | "audio" | "music";

type PriceTier = { label: string; price?: number };
export type MediaPricing = {
  billingMode: string;
  currency?: "CNY";
  rate?: number;
  unitPrice?: number;
  tiers: PriceTier[];
  timeDependent?: boolean;
};

export type MediaModel = {
  id: string;
  kind: MediaKind;
  sizes: string[];
  resolutions: string[];
  durations: number[];
  aspectRatios: string[];
  maxRefs: number;
  minRefs: number;
  canGenerate?: boolean;
  videoWorkflow?: VideoWorkflow;
  note?: string;
  pricing?: MediaPricing;
};

export type MediaGroup = { id: number; name: string; models: MediaModel[] };

type Params = VideoRequestFields & {
  size?: string;
  resolution?: string;
  duration?: number;
  aspectRatio?: string;
  references: string[];
};

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function amount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function authorizedGroups(profile: Profile): number[] {
  const source = record(profile);
  if (typeof source.email !== "string" || !source.email.trim() ||
      typeof source.expires_at !== "string" || !Number.isFinite(Date.parse(source.expires_at)) ||
      authorizationInvalid(profile)) return [];

  // Some profile producers expose explicit groups. An empty/malformed list is authoritative.
  if (source.groups !== undefined) {
    if (!Array.isArray(source.groups)) return [];
    const ids = source.groups.map((group: unknown) => typeof group === "number" ? group : record(group).id);
    if (!ids.every((id): id is number => typeof id === "number" && Number.isSafeInteger(id) && id > 0) ||
        new Set(ids).size !== ids.length) return [];
    return ids;
  }
  if ((source.group_ids != null && !Array.isArray(source.group_ids)) ||
      (source.group_names != null && !Array.isArray(source.group_names))) return [];
  const authorization = modelAuthorization(profile);
  return authorization.requiresReauth ? [] : authorization.groups.map(({ id }) => id);
}

function groupRate(group: PlazaGroup, raw: Record<string, unknown>, mode: string) {
  if (mode === "image" && group.image_rate_independent) return amount(raw.image_rate_multiplier);
  if (mode === "video" && group.video_rate_independent) return amount(raw.video_rate_multiplier);
  // A malformed explicit override cannot safely fall back to another price.
  return amount(raw.user_rate_multiplier ?? raw.rate_multiplier);
}

function modelPricing(model: PlazaModel, group: PlazaGroup, raw: Record<string, unknown>, rawModel: Record<string, unknown>): MediaPricing | undefined {
  if (!model.pricing) return undefined;
  const mode = model.pricing.billing_mode;
  const pricing = record(rawModel.pricing);
  const intervals = pricing.intervals;
  const malformedRates = [raw.image_rate_independent, raw.video_rate_independent, raw.peak_rate_enabled]
    .some((value) => value != null && typeof value !== "boolean");
  return {
    billingMode: mode,
    // The plaza's paidRequestPrice and the existing desktop paidModelPrice use
    // CNY face values for channel image/request/video prices, without FX conversion.
    currency: ["image", "per_request", "video"].includes(mode) ? "CNY" : undefined,
    rate: malformedRates ? undefined : groupRate(group, raw, mode),
    unitPrice: amount(pricing.per_request_price),
    tiers: Array.isArray(intervals) ? intervals.map((item) => {
      const tier = record(item);
      return { label: typeof tier.tier_label === "string" ? tier.tier_label : "", price: amount(tier.per_request_price) };
    }) : [],
    timeDependent: group.peak_rate_enabled || rawModel.time_pricing != null ||
      (intervals != null && !Array.isArray(intervals)),
  };
}

function seedanceResolutions(raw: Record<string, unknown>, id: string): string[] {
  const pricing = record(raw.seedance_pricing);
  if (!Array.isArray(pricing.second_tiers)) return [];
  return pricing.second_tiers.flatMap((item) => {
    const tier = record(item);
    if (tier.model_id !== id || typeof tier.resolution !== "string" ||
        !/^(?:480p|720p|1080p|2k|4k)$/i.test(tier.resolution)) return [];
    return [tier.resolution];
  });
}

function collectMediaGroups(plaza: unknown, ids: number[], allowGenerate: boolean): MediaGroup[] {
  if (!ids.length) return [];
  const source = record(plaza);
  if (!Array.isArray(source.groups)) return [];
  let groups: PlazaGroup[];
  try {
    groups = parseModelPlaza(plaza);
  } catch {
    return [];
  }
  const rawGroups = new Map<number, Record<string, unknown>>();
  for (const item of source.groups) {
    const raw = record(item);
    if (typeof raw.id === "number" && !rawGroups.has(raw.id)) rawGroups.set(raw.id, raw);
  }
  const output: MediaGroup[] = [];
  // Keep the remaining groups in the requested order with group 15 first.
  for (const id of [...ids].sort((left, right) => Number(right === 15) - Number(left === 15))) {
    const group = groups.find((candidate) => candidate.id === id);
    const raw = rawGroups.get(id);
    if (!group || !raw || !Array.isArray(raw.models)) continue;
    const models = new Map<string, MediaModel>();
    for (const model of group.models) {
      // Only these exact IDs have a matching fixed-group endpoint and per-request settlement.
      const sound = model.name === "muse-tts" ? "audio" as const :
        ["suno-v6","suno-v6-mini","suno-v6-wild"].includes(model.name) ? "music" as const : undefined;
      const known = sound && id===15 && model.platform==="openai" && model.pricing?.billing_mode==="per_request"
        ? {kind:sound, sizes:[], durations:[], resolutions:[], aspectRatios:[], minRefs:0, maxRefs:0,canGenerate:true}
        : mediaCapabilities(model.name);
      const kind = known?.kind ?? catalogKind(model.name, model.pricing?.billing_mode ?? "", (model.pricing?.image_output_price ?? 0) > 0);
      if (!kind || model.name.length > 200 || !/^[a-z\d_.:/-]+$/i.test(model.name)) continue;
      const existing = models.get(model.name);
      if (existing) {
        // The native request has no platform selector to disambiguate duplicate IDs.
        existing.canGenerate = false;
        existing.videoWorkflow = undefined;
        existing.pricing = undefined;
        continue;
      }
      const rawModel = record(raw.models.find((item) => {
        const candidate = record(item);
        return candidate.name === model.name && candidate.platform === model.platform;
      }));
      const resolutions = [...new Set(seedanceResolutions(raw, model.name))];
      const capabilities = resolutions.length ? seedanceCapabilities(model.name, resolutions) ?? known : known;
      const supportedPlatform = kind === "image"
        ? ["openai", "gemini", "grok", "antigravity"].includes(model.platform)
        : ["openai", "grok"].includes(model.platform);
      const workflow = allowGenerate && kind === "video" && id === 15 && raw.seedance_pricing == null
        ? videoWorkflow(model.name, model.platform, model.pricing?.billing_mode, rawModel.video_workflows)
        : undefined;
      models.set(model.name, {
        id: model.name, kind, sizes: [], resolutions: [], durations: [], aspectRatios: [],
        minRefs: 0, ...capabilities, maxRefs: Math.min(capabilities?.maxRefs ?? 0, 4),
        canGenerate: allowGenerate && Boolean(capabilities) && capabilities?.canGenerate !== false && supportedPlatform &&
          (kind !== "video" || raw.seedance_pricing == null),
        videoWorkflow: workflow,
        ...(workflow === "extend" ? {
            durations: Array.from({length:12},(_,i)=>i+4), resolutions: [], aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
          } : {}),
        note: model.note || undefined, pricing: modelPricing(model, group, raw, rawModel),
      });
    }
    if (models.size) output.push({ id, name: group.name, models: [...models.values()] });
  }
  return output;
}

/** Use the unwrapped vand_plaza object and intersect it with device authorization. */
export function mediaGroups(plaza: unknown, profile: Profile): MediaGroup[] {
  const ids = authorizedGroups(profile);
  if (!ids.length) return [];
  return collectMediaGroups(plaza, ids, true);
}

/** Read-only public media catalog preview across all plaza groups (never generatable). */
export function publicMediaGroups(plaza: unknown): MediaGroup[] {
  const source = record(plaza);
  if (!Array.isArray(source.groups)) return [];
  let groups: PlazaGroup[];
  try {
    groups = parseModelPlaza(plaza);
  } catch {
    return [];
  }
  const ids = [...new Set(groups.map((group) => group.id).filter((id) => Number.isSafeInteger(id) && id > 0))];
  return collectMediaGroups(plaza, ids, false);
}

function imageTier(size: string): string | undefined {
  if (/^[1248]k$/i.test(size)) return size.toUpperCase();
  const dimensions = /^(\d+)x(\d+)$/i.exec(size);
  if (!dimensions) return undefined;
  const width = Number(dimensions[1]), height = Number(dimensions[2]);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) return undefined;
  const edge = Math.max(width, height);
  if (edge <= 1024) return "1K";
  if (edge <= 2048) return "2K";
  if (edge <= 4096) return "4K";
  return "8K";
}

function supported(value: string | undefined, options: string[]) {
  return value === undefined || (typeof value === "string" && options.some((option) => option.toLowerCase() === value.toLowerCase()));
}

function selectedPrice(tiers: PriceTier[], labels: (string | undefined)[]) {
  const selected = labels.filter((label): label is string => Boolean(label)).map((label) => label.toLowerCase());
  const matches = tiers.filter((tier) => selected.includes(tier.label.toLowerCase()));
  return matches.length === 1 ? amount(matches[0].price) : undefined;
}

/** Numeric estimate in CNY for one output. Undefined means the price cannot be established. */
export function estimateAmount(model: MediaModel, params: Params): number | undefined {
  const pricing = model.pricing;
  const mode = pricing?.billingMode;
  const multiplier = amount(pricing?.rate);
  if (!pricing || model.canGenerate === false || params.videoOptions !== undefined ||
      ((model.kind === "audio" || model.kind === "music") && (model.canGenerate!==true || mode!=="per_request")) ||
      pricing.currency !== "CNY" || pricing.timeDependent || multiplier === undefined ||
      !Array.isArray(params.references) || params.references.some((reference) => typeof reference !== "string" || !reference.trim()) ||
      params.references.length < model.minRefs || params.references.length > Math.min(model.maxRefs, 4) ||
      !supported(params.size, model.sizes) || !supported(params.resolution, model.resolutions) ||
      !supported(params.aspectRatio, model.aspectRatios) ||
      (params.duration !== undefined && !model.durations.includes(params.duration))) return undefined;

  const size = params.size ?? (model.sizes.length === 1 ? model.sizes[0] : undefined);
  const resolution = params.resolution ?? (model.resolutions.length === 1 ? model.resolutions[0] : undefined);
  const sizeTier = imageTier(size ?? "");
  const resolutionTier = imageTier(resolution ?? "");
  if (model.kind === "image" && sizeTier && resolutionTier && sizeTier !== resolutionTier) return undefined;
  let price: number | undefined;
  if (mode === "image" || mode === "per_request") {
    price = pricing.tiers.length ? selectedPrice(pricing.tiers, [size, resolution, sizeTier, resolutionTier]) : amount(pricing.unitPrice);
    if (price !== undefined) price *= multiplier;
  } else if (mode === "video" && params.duration !== undefined && Number.isSafeInteger(params.duration) && params.duration > 0) {
    // Generic video cards require an explicit model/resolution tier. A base
    // per_request_price alone does not establish the selected resolution rate.
    const rate = selectedPrice(pricing.tiers, [resolution]);
    if (rate !== undefined) price = rate * params.duration * multiplier;
  }
  return amount(price);
}

/** An estimate describes one output. All amounts remain subject to actual settlement. */
export function estimate(model: MediaModel, params: Params, lang: "zh" | "en"): string {
  const pricing = model.pricing;
  const settlement = lang === "zh" ? "按实际结算" : "Subject to actual settlement";
  const price = estimateAmount(model, params);
  if (price === undefined) {
    const rules: Record<string, [string, string]> = {
      token: ["按实际 Token 用量计费", "Billed by actual token usage"],
      image: ["按张及尺寸档位计费", "Billed per image and size tier"],
      video: ["按实际视频时长及清晰度计费", "Billed by actual video duration and resolution"],
      per_request: ["按次计费", "Billed per request"],
    };
    const rule = rules[pricing?.billingMode ?? ""]?.[lang === "zh" ? 0 : 1];
    const schedule = pricing?.timeDependent ? (lang === "zh" ? "分时或高峰倍率适用" : "Time or peak multipliers apply") : undefined;
    return [rule, schedule, settlement].filter(Boolean).join(lang === "zh" ? "，" : ". ");
  }
  const formatted = price > 0 && price < 0.0001 ? "< CNY 0.0001" : "CNY " + price.toLocaleString("en-US", {
    minimumFractionDigits: 2, maximumFractionDigits: 4,
  });
  return lang === "zh" ? `预计 ${formatted}，${settlement}` : `Estimated ${formatted}. ${settlement}`;
}
