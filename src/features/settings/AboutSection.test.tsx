import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n";
import { APP_VERSION } from "@/version/app-version";
import { openExternal } from "@/lib/platform";
import { AboutSection } from "./AboutSection";

vi.mock("@/lib/platform", () => ({ openExternal: vi.fn() }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe("AboutSection", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    await i18n.changeLanguage("zh");
  });

  it.each(["zh", "en", "ko"])("shows the release identity and original license attribution in %s", async (language) => {
    await i18n.changeLanguage(language);
    await act(async () => root.render(<AboutSection />));

    expect(container.textContent).toContain("V& Code v" + APP_VERSION);
    expect(container.textContent).toContain("VAND.APP");
    expect(container.textContent).toContain("macOS");
    expect(container.textContent).toContain("Windows");
    expect(container.textContent).toContain("MIT");
    expect(container.textContent).toContain("Copyright (c) 2026 zhukunpenglinyutong");
    expect(container.textContent).toContain("朱昆鹏");
    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual([
      i18n.t("settings.aboutWebsite"), i18n.t("settings.updateNow"), i18n.t("settings.aboutRepository"),
    ]);
    expect(openExternal).not.toHaveBeenCalled();
    for (const button of buttons) await act(async () => button.click());
    expect(vi.mocked(openExternal).mock.calls).toEqual([
      ["https://vand.app"], ["https://vand.app/download"], ["https://github.com/koso-cc/vand-code"],
    ]);
  });
});
