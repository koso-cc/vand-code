import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import i18n from "@/lib/i18n";
import { CHANGELOG_DATA } from "@/version/changelog";
import { ReleaseNotesPane } from "./ReleaseNotesPane";
import { useReleaseNotesTabStore } from "./notes-tab";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it("adds the new chat fix ahead of the retained history", () => {
  expect(CHANGELOG_DATA[0]).toMatchObject({ version: "1.6.1", date: "2027-01-02" });
  expect(CHANGELOG_DATA.map((entry) => entry.version)).toEqual([
    "1.6.1", "1.6.0", "1.5.0", "1.4.0", "1.3.0", "1.2.0", "1.1.0", "1.0.0", "0.9.0", "0.8.0", "0.7.0", "0.6.0", "0.5.0", "0.4.0", "0.3.0", "0.2.0",
  ]);
});

describe("ReleaseNotesPane", () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    useReleaseNotesTabStore.setState({ open: true, active: true, unreadVersion: undefined });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    container.remove();
    await i18n.changeLanguage("zh");
  });

  it.each([
    ["zh", ["zh-CN", "en"], "修复新建会话，改进画布选模"],
    ["en", ["en", "zh-CN"], "New chat fix and Canvas model selection"],
    ["ko", ["ko", "en", "zh-CN"], "새 대화 오류 수정 및 캔버스 모델 선택 개선"],
  ] as const)("shows the v1.6.1 notes in %s", async (language, languages, localizedReview) => {
    await i18n.changeLanguage(language);
    await act(async () => root!.render(<ReleaseNotesPane />));

    const notes = [...container.querySelectorAll("[lang]")];
    expect(notes.map((part) => part.getAttribute("lang"))).toEqual(languages);
    expect(notes[0].textContent).toContain(localizedReview);
    expect(notes[0].textContent).toContain("macOS");
    expect(notes[0].textContent).toContain("SHA-256");
    expect(container.querySelector("h1")?.textContent).toBe("V& Code v1.6.1");
    expect(container.querySelectorAll("a, button")).toHaveLength(0);
  });

  it("shows the locally recorded V& Code version announcement", async () => {
    useReleaseNotesTabStore.getState().announceNewVersion(CHANGELOG_DATA[0].version);

    await act(async () => root!.render(<ReleaseNotesPane />));

    expect(container.querySelector("strong")?.textContent).toContain("v1.6.1");
    expect(container.textContent).toContain(i18n.t("changelog.newVersion"));
  });

  it("retains the v1.6.0 element selection announcement", async () => {
    useReleaseNotesTabStore.getState().announceNewVersion("1.6.0");
    await act(async () => root!.render(<ReleaseNotesPane />));
    expect(container.textContent).toContain("页面元素点选与视觉修改草稿");
  });

  it("retains the v1.4.0 timeline announcement", async () => {
    useReleaseNotesTabStore.getState().announceNewVersion("1.4.0");
    await act(async () => root!.render(<ReleaseNotesPane />));
    expect(container.textContent).toContain("从分镜到成片");
  });

  it("retains the v0.4.0 review announcement", async () => {
    useReleaseNotesTabStore.getState().announceNewVersion("0.4.0");
    await act(async () => root!.render(<ReleaseNotesPane />));
    expect(container.textContent).toContain("V& Code v0.4.0 · Windows");
    expect(container.textContent).toContain("审查仅覆盖可验证的文件补丁");
    expect(container.querySelector("h1")?.textContent).toBe("V& Code v0.4.0");
  });

  it("retains the v0.5.0 checkpoint announcement", async () => {
    useReleaseNotesTabStore.getState().announceNewVersion("0.5.0");
    await act(async () => root!.render(<ReleaseNotesPane />));
    expect(container.textContent).toContain("V& Code v0.5.0 · Windows");
    expect(container.textContent).toContain("Arbitrary terminal writes are outside its scope.");
  });

  it.each(["0.3.0", "0.2.0"])("renders the retained notes when v%s is announced", async (version) => {
    useReleaseNotesTabStore.getState().announceNewVersion("v" + version);

    await act(async () => root!.render(<ReleaseNotesPane />));

    expect(container.querySelector("strong")?.textContent).toBe("V& Code v" + version);
    expect(container.textContent).not.toContain("Windows private preview");
  });

  it("does not announce an upstream version without local release notes", async () => {
    useReleaseNotesTabStore.getState().announceNewVersion("1.3.1");

    await act(async () => root!.render(<ReleaseNotesPane />));

    expect(container.textContent).not.toContain("v1.3.1");
    expect(container.textContent).not.toContain(i18n.t("changelog.newVersion"));
    expect(container.textContent).toContain(i18n.t("settings.updateNotesEmpty"));
  });
});
