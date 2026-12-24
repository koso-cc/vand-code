import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { ipc } from "@/lib/ipc";
import type { Profile } from "../billing";
import { estimateMemberCost, loadMemberUsage, loadOffers, parseMemberUsage, resolveRoute, restoreMemberUsage } from "./routes";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const profile: Profile = { email: "test@example.org", group_id: 2, group_name: "Authorized", expires_at: "2099-01-01" };
const groupRoute = { model: "example", provider: "vand-group-2" };
const autoRoute = { model: "example", provider: "vand-auto" };
const fixedPricing = { billing_mode: "token", input_price: 0.000001, output_price: 0.000004,
  cache_read_price: 0.0000005, cache_write_price: 0.000002 };
const tokens = { total: 2000, input: 600, output: 1000, cacheRead: 300, cacheWrite: 100 };

function catalog(prices: object | null = fixedPricing, group: object = {}) {
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "vand_models") return { models: ["example", "private", "unauthorized"].map((slug) => ({ slug })) };
    if (command === "vand_plaza") return { groups: [
      { id: 2, name: "Authorized", rate_multiplier: 1.5, user_rate_multiplier: 2, ...group,
        models: ["example", "plaza-only"].map((name) => ({ name, pricing: prices })) },
      { id: 3, name: "Other", models: [{ name: "unauthorized" }, { name: "example" }] },
    ] };
    throw new Error("Unexpected command");
  });
  return loadOffers(profile);
}

const event = (type: string, fields: object = {}) => JSON.stringify({ type: "event_msg", payload: { type, ...fields } });
const start = (turn_id: string) => event("task_started", { turn_id });
const finish = (turn_id: string, type = "task_complete") => event(type, { turn_id });
const counters = { input_tokens: 1000, output_tokens: 1000, cached_input_tokens: 300,
  cache_write_input_tokens: 100, total_tokens: 2000 };
const snapshot = (total: object, turn_id?: string) => event("token_count", { turn_id, info: {
  last_token_usage: { total_tokens: 6 }, total_token_usage: total,
} });
const rollout = (...lines: string[]) => lines.join("\r\n");

beforeEach(() => vi.resetAllMocks());

describe("member routes", () => {
  it("uses the catalog, honors group scope, and copies the canonical group name", async () => {
    const offers = await catalog();
    expect(offers.map(({ route }) => route)).toEqual([
      autoRoute, { ...groupRoute, groupName: "Authorized" }, { model: "private", provider: "vand-auto" },
    ]);
    expect(resolveRoute(offers, profile, { ...groupRoute, groupName: "forged" })).toEqual({ ...groupRoute, groupName: "Authorized" });
    for (const invalid of [
      { ...groupRoute, provider: "vand-group-3" }, { ...groupRoute, provider: "vand-group-02" },
      { ...autoRoute, model: "unauthorized" }, { ...groupRoute, model: "plaza-only" },
      { ...groupRoute, model: "private" },
    ]) expect(resolveRoute(offers, profile, invalid)).toBeUndefined();
  });

  it("rejects stale, expired and cross-account offers", async () => {
    const offers = await catalog();
    for (const changed of [
      { ...profile, email: "other@example.org" }, { ...profile, expires_at: "2000-01-01" },
      { ...profile, group_ids: [2, 3] }, { ...profile, group_ids: [2, 2] },
    ]) expect(resolveRoute(offers, changed, autoRoute)).toBeUndefined();
    vi.mocked(invoke).mockClear();
    await expect(loadOffers({ ...profile, expires_at: "2000-01-01" })).resolves.toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("does not offer manual routes when the device catalog is unavailable", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("catalog offline")).mockResolvedValueOnce({ groups: [] });
    await expect(loadOffers(profile)).rejects.toThrow("catalog offline");
  });
});

describe("first turn usage", () => {
  it("uses the final cumulative snapshot inside the first turn, ignoring follow-ups and in-between occupancy", () => {
    expect(parseMemberUsage(rollout(
      start("team"), snapshot({ total_tokens: 1200 }), snapshot(counters), finish("team"),
      snapshot({ total_tokens: 4000 }), start("follow-up"), snapshot({ total_tokens: 8000 }), finish("follow-up"),
    ))).toEqual(tokens);
  });

  it("requires a matching first-turn end and excludes later counts when the boundary is ambiguous", () => {
    expect(parseMemberUsage(rollout(start("team"), snapshot(counters), finish("other")))).toBeUndefined();
    expect(parseMemberUsage(rollout(start("team"), start("later"), snapshot(counters), finish("later")))).toBeUndefined();
    expect(parseMemberUsage(rollout(finish("team"), start("later"), snapshot(counters), finish("later")))).toBeUndefined();
    expect(parseMemberUsage(rollout(start("team"), event("token_count", { info: { last_token_usage: counters } }), finish("team")))).toBeUndefined();
  });

  it("keeps a known zero and counts from an aborted turn while ignoring mismatched event IDs", () => {
    const nested = JSON.stringify({ type: "event_msg", payload: { msg: { type: "token_count", info: { total_token_usage: { total_tokens: 0 } } } } });
    expect(parseMemberUsage(rollout(start("team"), nested, snapshot(counters, "other"), finish("team", "turn_aborted")))).toEqual({ total: 0 });
    expect(parseMemberUsage(rollout(start("team"), snapshot(counters), finish("team", "turn_aborted")))).toEqual(tokens);
  });

  it("retries a terminal event that precedes index and transcript writes", async () => {
    vi.useFakeTimers();
    try {
      const offers = await catalog();
      const document = (text: string) => ({ text, name: "rollout.jsonl", path: "D:/member/rollout.jsonl", version: "1" });
      const read = vi.spyOn(ipc, "readSessionFile")
        .mockRejectedValueOnce(new Error("session not indexed"))
        .mockResolvedValueOnce(document(rollout(start("team"), snapshot(counters))))
        .mockResolvedValueOnce(document(rollout(start("team"), snapshot(counters), finish("team"),
          start("follow-up"), snapshot({ total_tokens: 7000 }), finish("follow-up"))));
      const pending = loadMemberUsage("native-id", "D:/member", offers, groupRoute);
      await vi.advanceTimersByTimeAsync(1000);
      const result = await pending;
      expect(result).toMatchObject(tokens);
      expect(result?.estimatedCost).toBeCloseTo(0.0099);
      expect(read).toHaveBeenCalledTimes(3);
      expect(read).toHaveBeenLastCalledWith("codex", "native-id", "D:/member");
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it("restores only finite numeric fields from persisted rows", () => {
    expect(restoreMemberUsage({ ...tokens, estimatedCost: 0, sessionId: "discard" })).toEqual({ ...tokens, estimatedCost: 0 });
    expect(restoreMemberUsage({ ...tokens, estimatedCost: Infinity })).toEqual(tokens);
    expect(restoreMemberUsage({ ...tokens, input: -1, estimatedCost: 2 })).toEqual({ total: 2000 });
    expect(restoreMemberUsage({ total: -1 })).toBeUndefined();
  });
});

describe("member cost in CNY", () => {
  it("applies the plaza per-token prices and the effective group rate", async () => {
    const offers = await catalog();
    expect(estimateMemberCost(offers, groupRoute, tokens)).toBeCloseTo(0.0099);
    expect(estimateMemberCost(offers, autoRoute, tokens)).toBeUndefined();
    expect(estimateMemberCost(offers, groupRoute, { total: 2000 })).toBeUndefined();
    expect(estimateMemberCost(offers, { ...groupRoute, model: "missing" }, tokens)).toBeUndefined();
  });

  it.each([
    [{ ...fixedPricing, cache_read_price: null }, {}],
    [{ ...fixedPricing, intervals: [{ min_tokens: 0, max_tokens: 2000 }] }, {}],
    [{ ...fixedPricing, billing_mode: "per_request" }, {}],
    [{ ...fixedPricing, reasoning_effort_multipliers: { high: 2 } }, {}],
    [{ ...fixedPricing, cache_write_1h_price: 0.000003 }, {}],
    [fixedPricing, { peak_rate_enabled: true }],
    [null, {}],
  ])("leaves a cost unavailable when snapshot pricing cannot be established (%#)", async (prices, group) => {
    expect(estimateMemberCost(await catalog(prices, group), groupRoute, tokens)).toBeUndefined();
  });
});
