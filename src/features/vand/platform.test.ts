import { describe, expect, it, vi } from "vitest";

describe("V& Code platform capability detection", () => {
  it("enables native review and team operations on Windows and macOS desktop, but not on web", async () => {
    for (const [isWeb, IS_WINDOWS, IS_MAC, expected] of [
      [false, true, false, true],
      [false, false, true, true],
      [false, false, false, false],
      [true, true, false, false],
      [true, false, true, false],
    ] as const) {
      vi.resetModules();
      vi.doMock("@/lib/platform", () => ({ isWeb, IS_WINDOWS, IS_MAC }));
      const mod = await import("./platform");
      expect(mod.supportsNativeVandOperations()).toBe(expected);
      expect(mod.supportsWindowsVandOperations()).toBe(expected);
    }
  });
});
