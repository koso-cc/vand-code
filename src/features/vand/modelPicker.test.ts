import { beforeEach, describe, expect, it } from "vitest";
import {
  buildModelOptions, formatModelPrice, matchesModel, modelAuthorization, modelManufacturer,
  modelPreferenceKey, offerRate, paidModelPrice, parseModelCatalog, parseModelPlaza,
  readModelPreferences, resolvedModelPrices, saveModelPreferences,
} from "./modelPicker";

const profile = { email: "test@example.org", group_id: 35, group_name: "国模系列", expires_at: "2099-01-01" };

function plaza(pricing: Record<string, unknown> = {}, group: Record<string, unknown> = {}) {
  return parseModelPlaza({ groups: [{
    id: 35, name: "国模系列", description: "自部署", rate_multiplier: 0.25,
    models: [{ name: "qwen4-max", platform: "openai", pricing: {
      billing_mode: "token", input_price: 0.00001, output_price: 0.00003,
      cache_read_price: 0.0000005, cache_write_price: 0.0000125,
      cache_write_1h_price: 0.00003, cache_write_12h_price: 0.000025, ...pricing,
    } }], ...group,
  }] });
}

describe("VAND model catalog", () => {
  it("uses selectable IDs as the discovery authority, with exact matching", () => {
    const catalog = parseModelCatalog({ models: [{ slug: "qwen4-max", input_modalities: ["text"] }, { slug: "extra" }] });
    const options = buildModelOptions(["qwen4-max", "qwen4-max", "my/qwen4-max", ""], catalog, plaza());
    expect(options.map((option) => option.id)).toEqual(["qwen4-max", "my/qwen4-max"]);
    expect(options[0].offers).toHaveLength(1);
    expect(options[1].offers).toHaveLength(0);
  });

  it("reads Codex capabilities without deriving them from a model name", () => {
    const result = parseModelCatalog({ models: [
      { slug: "known", display_name: "Known model", context_window: 128000, input_modalities: ["text", "image"],
        supported_reasoning_levels: [{ effort: "none" }, { effort: "high" }], supports_parallel_tool_calls: true, supports_search_tool: true },
      { slug: "gpt-future-reasoning-vision", supported_reasoning_levels: [{ effort: "none" }] },
      { slug: "bad", context_window: -1, input_modalities: [false, "audio"] },
    ] });
    expect(result.get("known")).toMatchObject({ name: "Known model", context: 128000, modalities: ["text", "image"], reasoning: true, tools: true, search: true });
    expect(result.get("gpt-future-reasoning-vision")).toMatchObject({ modalities: [], reasoning: false, tools: false });
    expect(result.get("bad")).toMatchObject({ context: undefined, modalities: ["audio"] });
    expect(parseModelCatalog({ data: [{ id: "legacy" }] }).has("legacy")).toBe(true);
    expect(() => parseModelCatalog({ error: "401" })).toThrow();
  });

  it("searches manufacturers and group names independently of gateway protocol", () => {
    const option = buildModelOptions(["qwen4-max"], new Map(), plaza())[0];
    expect(option.vendor.name).toBe("Alibaba");
    expect(matchesModel(option, "阿里 国模")).toBe(true);
    expect(matchesModel(option, "Alibaba qwen")).toBe(true);
    expect(matchesModel(option, "Anthropic")).toBe(false);
    expect(modelManufacturer("route/claude-future").name).toBe("Anthropic");
    expect(modelManufacturer("qwen4-max", "openai").name).toBe("Alibaba");
    expect(modelManufacturer("custom-model").name).toBe("other");
  });

  it("rejects malformed plaza envelopes and invalid group IDs", () => {
    expect(() => parseModelPlaza({ data: { groups: [] } })).toThrow();
    expect(parseModelPlaza({ groups: [{ id: -1, name: "invalid", models: [] }] })).toEqual([]);
    expect(plaza({ input_price: Infinity, output_price: -3 })[0].models[0].pricing).toMatchObject({ input_price: null, output_price: null });
  });
});

describe("VAND group authorization", () => {
  it("retains legacy single-group scope and explicit multi-group scope", () => {
    expect(modelAuthorization(profile)).toEqual({ groups: [{ id: 35, name: "国模系列" }], requiresReauth: false });
    expect(modelAuthorization({ ...profile, group_ids: [35, 21], group_names: ["国模", "ChatGPT"] }).groups)
      .toEqual([{ id: 35, name: "国模" }, { id: 21, name: "ChatGPT" }]);
    expect(modelAuthorization(null).groups).toEqual([]);
  });

  it("requests renewed authorization for old multi-group credentials", () => {
    expect(modelAuthorization({ ...profile, group_name: "多分组（7）" })).toEqual({ groups: [], requiresReauth: true });
    expect(modelAuthorization({ ...profile, group_name: "Multi-group (7)", group_ids: [], group_names: [] }).requiresReauth).toBe(true);
    for (const group_ids of [[0], [1.5], [35, 35], [Number.MAX_SAFE_INTEGER + 1]]) {
      expect(modelAuthorization({ ...profile, group_ids }).requiresReauth).toBe(true);
    }
  });
});

describe("VAND public prices", () => {
  it("matches the plaza's CNY rates per million tokens, including zero", () => {
    const group = plaza()[0];
    const offer = { group, model: group.models[0] };
    expect(offerRate(offer)).toBe(0.25);
    expect(paidModelPrice(offer, offer.model.pricing!.input_price)).toBe(2.5);
    expect(formatModelPrice([2.5])).toBe("¥2.50");
    expect(formatModelPrice([0, 2.5, NaN, undefined])).toBe("¥0.00–¥2.50");
    expect(formatModelPrice([null, undefined])).toBe("—");
    expect(formatModelPrice([0.0000001])).toBe("< ¥0.0001");
    const zero = { ...offer, group: { ...group, user_rate_multiplier: 0 } };
    expect(paidModelPrice(zero, 1)).toBe(0);
    expect(paidModelPrice({ ...offer, group: { ...group, rate_multiplier: undefined } }, 1)).toBeUndefined();
  });

  it("resolves absolute and relative context tiers with the site's cache-duration rules", () => {
    const group = plaza({ intervals: [
      { min_tokens: 128001, max_tokens: null, input_multiplier: 2, output_price: 0,
        cache_write_multiplier: 2, tier_label: ">128K" },
      { min_tokens: 0, max_tokens: 128000, cache_write_price: 0 },
    ] })[0];
    const tiers = resolvedModelPrices(group.models[0]);
    expect(tiers[0]).toMatchObject({ cache_write_price: 0, cache_write_1h_price: 0, cache_write_12h_price: 0 });
    expect(tiers[1]).toMatchObject({ label: ">128K", input_price: 0.00002, output_price: 0,
      cache_write_price: 0.000025, cache_write_1h_price: 0.00006, cache_write_12h_price: 0.00005 });
  });

  it("keeps image, video and per-request units distinct from token prices", () => {
    for (const mode of ["image", "video", "per_request"]) {
      const group = plaza({ billing_mode: mode, per_request_price: 2 }, {
        rate_multiplier: 3, image_rate_independent: true, image_rate_multiplier: 0.5,
        video_rate_independent: true, video_rate_multiplier: 0.75,
      })[0];
      const offer = { group, model: group.models[0] };
      expect(paidModelPrice(offer, 2)).toBe(mode === "image" ? 1 : mode === "video" ? 1.5 : 6);
    }
  });
});

describe("VAND model preferences", () => {
  beforeEach(() => localStorage.clear());

  it("persists favorites and recents separately for each account", () => {
    const first = modelPreferenceKey("First@example.org");
    const second = modelPreferenceKey("second@example.org");
    saveModelPreferences(first, { favorites: ["a"], recent: ["b"] });
    expect(readModelPreferences(first)).toEqual({ favorites: ["a"], recent: ["b"] });
    expect(readModelPreferences(second)).toEqual({ favorites: [], recent: [] });
    expect(modelPreferenceKey("first@example.org")).toBe(first);
  });

  it("recovers from corrupt data and bounds and deduplicates stored model IDs", () => {
    const key = modelPreferenceKey("test@example.org");
    localStorage.setItem(key, "{");
    expect(readModelPreferences(key).favorites).toEqual([]);
    localStorage.setItem(key, JSON.stringify({ favorites: [null, "", "a", "a", "b"], recent: Array.from({ length: 20 }, (_, i) => String(i)) }));
    expect(readModelPreferences(key).favorites).toEqual(["a", "b"]);
    expect(readModelPreferences(key).recent).toHaveLength(12);
  });
});
