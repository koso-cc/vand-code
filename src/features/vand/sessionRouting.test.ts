// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_SESSION, resolveLaunchModel, resolveSessionProvider } from "@/features/chat/store/stream";
import { projectModel, projectRoute, projectRouteForNewChat, routeGroup, selectVandRoute, setProjectModel, setProjectRoute, vandError } from "./sessionRouting";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

const left = { engine: "codex", sessionId: null, workspacePath: "D:/left" };
const right = { engine: "codex", sessionId: "saved", workspacePath: "D:/right" };
const start = { active: right, openTabs: [left, right], bySession: { "codex/saved": EMPTY_SESSION } };

describe("VAND per-session routing", () => {
  beforeEach(() => { localStorage.clear(); mocks.invoke.mockReset(); });
  it("scopes new and saved selections independently even when focus changes", () => {
    const a = selectVandRoute(start, left, "model-a", 35)!;
    const b = selectVandRoute(a, right, "model-b", 21)!;
    expect(a.active).toBe(right);
    const [l, r] = b.openTabs;
    const resumed = b.bySession["codex/saved"];
    expect(resolveSessionProvider(l, undefined)).toBe("vand-group-35");
    expect(resolveSessionProvider(r, resumed)).toBe("vand-group-21");
    expect(resolveLaunchModel(l, undefined)).toBe("model-a");
    expect(resolveLaunchModel(r, resumed)).toBe("model-b");
    const reset = selectVandRoute(b, right, "model-c", null)!;
    expect(resolveSessionProvider(reset.active, reset.bySession["codex/saved"])).toBe("vand-auto");
    expect(reset.openTabs[0]).toBe(l);
    expect(start.bySession["codex/saved"].activeProvider).toBeNull();
  });
  it("ignores closed, loading, running and queued tabs", () => {
    expect(selectVandRoute({ ...start, openTabs: [right] }, left, "a", 35)).toBeNull();
    for (const patch of [{ loading: true }, { streaming: true }, { queue: [{ id: "q", text: "", images: [], queuedAt: 0 }] }]) {
      const bySession = { "codex/saved": { ...EMPTY_SESSION, ...patch } };
      expect(selectVandRoute({ ...start, bySession }, right, "a", 21)).toBeNull();
    }
  });
  it("rejects malformed IDs and preserves an explicit automatic selection", () => {
    for (const bad of [0, -1, 1.5, NaN, Infinity]) expect(selectVandRoute(start, left, "a", bad)).toBeNull();
    for (const value of ["vand-auto", "other", "vand-group-12/3", "vand-group-01", undefined]) expect(routeGroup(value)).toBeNull();
    expect(routeGroup("vand-group-21")).toBe(21);
  });
  it("stores only a model per project and can remove it", () => {
    setProjectModel("D:/left", "model-a");
    setProjectModel("D:/right", "model-b");
    expect(projectModel("D:/left")).toBe("model-a");
    setProjectModel("D:/left", null);
    expect(projectModel("D:/left")).toBeNull();
    expect(projectModel("D:/right")).toBe("model-b");
  });
  it("explains authorization, routing and network errors while retaining evidence", () => {
    expect(vandError("HTTP 401", "zh-CN")).toContain("重新授权");
    expect(vandError("GROUP_NOT_ALLOWED", "zh")).toContain("分组");
    expect(vandError("request timed out", "zh")).toContain("连接诊断");
    expect(vandError("HTTP 429", "en")).toBe("HTTP 429");
    expect(vandError("HTTP 503", "zh")).toContain("HTTP 503");
  });
});

describe("VAND project default model and group", () => {
  const email = "first@example.org";
  const path = "D:/left";
  const key = "vand.projectRoute.v2." + encodeURIComponent(path) + ":" + encodeURIComponent(email);
  beforeEach(() => { localStorage.clear(); mocks.invoke.mockReset(); });

  it("reads legacy model-only defaults with inherited routing without rewriting them", () => {
    setProjectModel(path, "old-model");
    expect(projectRoute(path, email)).toEqual({ model: "old-model" });
    expect(projectRouteForNewChat(path)).toEqual({ model: "old-model" });
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("isolates accounts and projects and preserves explicit automatic and fixed groups", () => {
    setProjectRoute(path, email, { model: "model-a", groupId: 35 });
    setProjectRoute(path, "second@example.org", { model: "model-b", groupId: null });
    setProjectRoute("D:/right", email, { model: "model-c", groupId: 21 });
    expect(projectRoute(path, " FIRST@EXAMPLE.ORG ")).toEqual({ model: "model-a", groupId: 35 });
    expect(projectRoute(path, "second@example.org")).toEqual({ model: "model-b", groupId: null });
    expect(projectRoute("D:/right", email)).toEqual({ model: "model-c", groupId: 21 });
    expect(projectRoute(path, "third@example.org")).toBeNull();
  });

  it("clears only the current account and prevents the legacy preference from returning", () => {
    setProjectModel(path, "old-model");
    setProjectRoute(path, email, { model: "new-model", groupId: 35 });
    setProjectRoute(path, email, null);
    expect(projectRoute(path, email)).toBeNull();
    expect(projectRoute(path, "second@example.org")).toEqual({ model: "old-model" });
    expect(projectModel(path)).toBe("old-model");
  });

  it("preserves an invalid state for missing or corrupt groups instead of choosing a billing group", () => {
    setProjectModel(path, "old-model");
    for (const value of ["{", JSON.stringify({ model: "a" }), JSON.stringify({ model: "a", groupId: "35" }),
      JSON.stringify({ model: "a", groupId: 0 }), JSON.stringify({ model: "a", groupId: 1.5 }),
      JSON.stringify({ model: "", groupId: null })]) {
      localStorage.setItem(key, value);
      expect(projectRoute(path, email)).toEqual({ invalid: true });
    }
  });

  it("rejects invalid writes and reports unavailable storage without claiming success", () => {
    for (const groupId of [0, -1, 1.5, NaN, Infinity]) {
      expect(() => setProjectRoute(path, email, { model: "a", groupId })).toThrow();
    }
    expect(() => setProjectRoute(path, email, { model: " ", groupId: null })).toThrow();
    expect(() => setProjectRoute(path, "", { model: "a", groupId: null })).toThrow();
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    try { expect(() => setProjectRoute(path, email, { model: "a", groupId: 35 })).toThrow(); }
    finally { write.mockRestore(); }
  });

  it("uses the current native account on a cold start and retains a revoked fixed group", async () => {
    setProjectRoute(path, email, { model: "model-a", groupId: 35 });
    mocks.invoke.mockResolvedValue({ email: "second@example.org", group_ids: [21] });
    expect(await projectRouteForNewChat(path)).toBeNull();
    expect(mocks.invoke).toHaveBeenCalledWith("vand_profile");
    mocks.invoke.mockResolvedValue({ email, group_ids: [21] });
    expect(await projectRouteForNewChat(path)).toEqual({ model: "model-a", groupId: 35 });
    mocks.invoke.mockRejectedValue(new Error("offline"));
    expect(await projectRouteForNewChat(path)).toEqual({ invalid: true });
    mocks.invoke.mockResolvedValue(null);
    expect(await projectRouteForNewChat(path)).toEqual({ invalid: true });
  });
});
