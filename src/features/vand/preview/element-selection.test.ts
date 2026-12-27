import { describe, expect, it } from "vitest";
import { parseElementSelection } from "./element-selection";

describe("parseElementSelection", () => {
  it("keeps bounded, useful DOM context and normalizes visible text", () => {
    expect(parseElementSelection({
      tag: "BUTTON", selector: "main > button.primary", id: "buy", classes: ["primary", "wide"],
      role: "button", ariaLabel: "Buy now", text: "  Buy\n now  ", rect: { x: 12, y: 25, width: 120, height: 36 },
    })).toEqual({
      tag: "button", selector: "main > button.primary", id: "buy", classes: ["primary", "wide"],
      role: "button", ariaLabel: "Buy now", text: "Buy now", rect: { x: 12, y: 25, width: 120, height: 36 },
    });
  });

  it("rejects malformed selectors and impossible or oversized geometry", () => {
    const base = { tag: "div", selector: "#hero", rect: { x: 0, y: 0, width: 10, height: 10 } };
    expect(parseElementSelection({ ...base, selector: "x".repeat(241) })).toBeNull();
    expect(parseElementSelection({ ...base, rect: { x: 0, y: 0, width: -1, height: 10 } })).toBeNull();
    expect(parseElementSelection({ ...base, tag: "<script>" })).toBeNull();
    expect(parseElementSelection(null)).toBeNull();
  });
});
