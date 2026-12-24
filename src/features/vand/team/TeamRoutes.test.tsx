import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n";
import { MemberPicker, TeamTotals } from "./TeamRoutes";
import type { MemberOffers } from "./routes";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const auto = { model: "example", provider: "vand-auto" };
const explicit = { model: "example", provider: "vand-group-2", groupName: "Authorized" };
const offers: MemberOffers = [{ route: auto, scope: "test" }, { route: explicit, scope: "test" }];
let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render(children: ReactNode) {
  await act(async () => root.render(children));
}

async function select(element: HTMLSelectElement, value: string) {
  await act(async () => {
    element.value = value;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("member route picker", () => {
  it("offers inheritance and independent model/group choices with accessible member labels", async () => {
    const first = vi.fn();
    const second = vi.fn();
    await render(<>
      <MemberPicker index={0} offers={offers} onChange={first} disabled={false} />
      <MemberPicker index={1} offers={offers} route={explicit} onChange={second} disabled={false} />
    </>);
    const [one, two] = container.querySelectorAll("select");
    expect(one.labels?.[0].textContent).toContain("Model and group for member 1");
    expect(two.labels?.[0].textContent).toContain("Model and group for member 2");
    expect(one.value).toBe("");
    expect(two.selectedOptions[0].textContent).toContain("example · Authorized");
    await select(one, one.options[1].value);
    expect(first).toHaveBeenCalledWith(auto);
    expect(second).not.toHaveBeenCalled();
    await select(two, "");
    expect(second).toHaveBeenCalledWith();
  });

  it("marks a disappeared selection unavailable and respects the disabled prop", async () => {
    await render(<MemberPicker index={0} offers={[]} route={explicit} onChange={vi.fn()} disabled />);
    const picker = container.querySelector("select")!;
    expect(picker.disabled).toBe(true);
    expect(picker.selectedOptions[0].disabled).toBe(true);
    expect(picker.selectedOptions[0].textContent).toContain("Unavailable");
  });
});

describe("team totals", () => {
  const priced = { total: 2000, input: 1800, output: 200, cacheRead: 0, cacheWrite: 0, estimatedCost: 0.125 };

  it("shows independent token and cost coverage and never prices automatic routing", async () => {
    await render(<TeamTotals rows={[
      { model: explicit.model, provider: explicit.provider, usage: priced },
      { model: auto.model, provider: auto.provider, usage: { ...priced, estimatedCost: 99 } },
      {},
    ]} />);
    const rows = container.querySelectorAll("tbody tr");
    expect(rows[0].textContent).toContain("¥0.125");
    expect(rows[1].textContent).toContain("Auto routing");
    expect(rows[1].textContent).toContain("Unavailable");
    expect(rows[2].textContent).toContain("No data yet");
    expect(container.querySelector("tfoot")?.textContent).toContain("4,000 (2 of 3)");
    expect(container.querySelector("tfoot")?.textContent).toContain("¥0.125 (1 of 3)");
    expect(container.textContent).not.toContain("¥99");
  });

  it("includes a known zero and renders the complete sum without partial coverage text", async () => {
    await render(<TeamTotals rows={[
      { usage: priced },
      { usage: { total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, estimatedCost: 0 } },
    ]} />);
    expect(container.querySelectorAll("tbody tr")[1].textContent).toContain("¥0.00");
    expect(container.querySelector("tfoot")?.textContent).toContain("¥0.125");
    expect(container.querySelector("tfoot")?.textContent).not.toContain("of 2");
  });
});
