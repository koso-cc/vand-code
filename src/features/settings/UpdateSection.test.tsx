import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, getAppVersion, copyText } = vi.hoisted(() => ({
  invoke: vi.fn(), getAppVersion: vi.fn(), copyText: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/lib/platform", () => ({ getAppVersion }));
vi.mock("@/lib/clipboard", () => ({ copyText }));

import i18n from "@/lib/i18n";
import { APP_VERSION } from "@/version/app-version";
import { zh } from "@/i18n/zh";
import { en } from "@/i18n/en";
import { ko } from "@/i18n/ko";
import { useUpdateStore, type UpdateRelease } from "@/features/update/store";
import { UpdateSection } from "./UpdateSection";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const release: UpdateRelease = {
  version: "1.0.0", newer: true, published: true, signed: true,
  notes: ["更清晰的设置页面", "Improved reliability"],
  size: 104857600, sha256: "abcdef01".repeat(8),
};

describe("UpdateSection", () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(async () => {
    vi.restoreAllMocks();
    localStorage.clear();
    useUpdateStore.setState(useUpdateStore.getInitialState(), true);
    invoke.mockReset().mockResolvedValue(release);
    getAppVersion.mockReset().mockResolvedValue("0.9.0");
    copyText.mockReset().mockResolvedValue(true);
    await i18n.changeLanguage("zh");
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    container.remove();
    vi.useRealTimers();
  });

  async function renderSection() {
    await act(async () => root!.render(<UpdateSection />));
  }

  function button(label: string): HTMLButtonElement {
    const found = Array.from(container.querySelectorAll("button")).find((element) =>
      (element.getAttribute("aria-label") ?? element.textContent)?.trim() === label,
    );
    expect(found, `button ${label}`).toBeDefined();
    return found!;
  }

  async function check() {
    await act(async () => button(i18n.t("settings.updateCheckNow")).click());
  }

  function expectDownloadHidden() {
    expect(container.textContent).not.toContain(i18n.t("settings.updateNow"));
    expect(container.querySelectorAll("a[href]")).toHaveLength(0);
  }

  it("reads the installed 0.9.0 version from native without querying releases on mount or rerender", async () => {
    await renderSection();
    expect(container.textContent).toContain("V& Code");
    expect(container.textContent).toContain("v0.9.0");
    expect(container.textContent).toContain("手动查询新版本");
    expect(container.querySelector('[role="switch"]')).toBeNull();
    expect(getAppVersion).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalled();
    expectDownloadHidden();

    await renderSection();
    await act(async () => i18n.changeLanguage("en"));
    expect(invoke).not.toHaveBeenCalled();
    expect(getAppVersion).toHaveBeenCalledTimes(1);
  });

  it("disables repeat clicks during a manual check and renders the available release", async () => {
    const pending = Promise.withResolvers<UpdateRelease>();
    invoke.mockReturnValueOnce(pending.promise);
    await renderSection();
    const checkButton = button("检查更新");
    await act(async () => { checkButton.click(); checkButton.click(); });
    expect(checkButton.disabled).toBe(true);
    expect(container.textContent).toContain("正在检查更新");
    expect(invoke).toHaveBeenCalledExactlyOnceWith("vand_check_update");

    await act(async () => pending.resolve(release));
    expect(checkButton.disabled).toBe(false);
    expect(container.textContent).toContain("发现新版本 v1.0.0");
    expect(container.textContent).toContain("100.0 MB");
    expect(container.textContent).toContain(release.notes[0]);
    expect(container.textContent).toContain(release.notes[1]);
    expect(container.textContent).toContain(release.sha256);
    expect(container.textContent).toContain("macOS 或 Windows");
    expect(container.textContent).toContain("同一安装包公布的校验值");
    expect(useUpdateStore.getState().hasUpdate).toBe(true);
  });

  it("opens only the fixed download page after the download button is clicked", async () => {
    await renderSection();
    await check();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain("立即更新");
    await act(async () => button("官网下载").click());
    expect(invoke).toHaveBeenLastCalledWith("plugin:opener|open_url", {
      url: "https://vand.app/download",
    });
  });

  it.each([
    [true, false, "0.9.0", "已是最新版本"],
    [false, true, "0.10.0", "未找到可下载的更新"],
    [false, false, "0.9.0", "未找到可下载的更新"],
  ] as const)("hides download for published=%s, newer=%s", async (published, newer, version, message) => {
    invoke.mockResolvedValueOnce({
      ...release, published, newer, version, size: published ? release.size : 0,
      sha256: published ? release.sha256 : "",
    });
    await renderSection();
    await check();
    expect(container.textContent).toContain(message);
    expectDownloadHidden();
    if (!published) {
      expect(container.textContent).not.toContain("SHA-256");
      expect(container.textContent).not.toContain("0 MB");
      expect(container.textContent).not.toContain(i18n.t("settings.updateReleaseNotes", { version }));
      expect(container.textContent).not.toContain(release.notes[0]);
      expect(container.querySelector('[role="note"]')).toBeNull();
    }
  });

  it.each([
    ["zh", "此安装包未签名"],
    ["en", "This installer is unsigned"],
    ["ko", "이 설치 파일은 서명되지 않았습니다"],
  ] as const)("warns about an unsigned installer in %s", async (language, warning) => {
    await i18n.changeLanguage(language);
    invoke.mockResolvedValueOnce({
      ...release, signed: false,
    });
    await renderSection();
    await check();
    expect(container.textContent).toContain(warning);
    expect(container.querySelector('[role="note"]')?.textContent).toContain("SHA-256");
  });

  it("shows an unavailable-service message and retry without exposing links or raw errors", async () => {
    invoke.mockRejectedValueOnce(new Error("https://unavailable.invalid/private"));
    await renderSection();
    await check();
    expect(container.querySelector('[role="alert"]')?.textContent)
      .toContain("版本服务暂不可用，可继续使用当前版本");
    expect(container.textContent).not.toContain("unavailable.invalid");
    expectDownloadHidden();

    await act(async () => button("重试").click());
    expect(container.textContent).toContain("发现新版本 v1.0.0");
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("copies the entire SHA-256 with feedback that resets", async () => {
    vi.useFakeTimers();
    await renderSection();
    await check();
    await act(async () => button("复制 SHA-256").click());
    expect(copyText).toHaveBeenCalledExactlyOnceWith(release.sha256);
    expect(button("已复制").title).toBe("已复制");
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(button("复制 SHA-256").title).toBe("复制 SHA-256");
  });

  it("keeps the checksum selectable when the clipboard rejects copying", async () => {
    copyText.mockResolvedValueOnce(false);
    await renderSection();
    await check();
    await act(async () => button("复制 SHA-256").click());
    expect(container.querySelector("code")?.textContent).toBe(release.sha256);
    expect(button("复制 SHA-256")).toBeDefined();
  });

  it("renders notes as plain text and handles an empty summary", async () => {
    invoke.mockResolvedValueOnce({ ...release, notes: ['<a href="https://example.invalid">release</a>'] });
    await renderSection();
    await check();
    expect(container.textContent).toContain('<a href="https://example.invalid">release</a>');
    expect(container.querySelector("a")).toBeNull();
    invoke.mockResolvedValueOnce({ ...release, notes: [] });
    await check();
    expect(container.textContent).toContain(i18n.t("settings.updateNotesEmpty"));
  });

  it("reports a failed browser open and allows the download button to retry", async () => {
    await renderSection();
    await check();
    invoke.mockRejectedValueOnce(new Error("opener unavailable"));
    await act(async () => button("官网下载").click());
    expect(container.querySelector('[role="alert"]')?.textContent)
      .toContain(i18n.t("settings.updateOpenDownloadFailed"));
    await act(async () => button("官网下载").click());
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows a readable fallback when the native version is unavailable", async () => {
    getAppVersion.mockResolvedValueOnce(null);
    await renderSection();
    expect(container.textContent).toContain(i18n.t("settings.updateVersionUnavailable"));
    expect(container.textContent).not.toContain("v0.9.0");
  });

  it("safely handles a native version result arriving after unmount", async () => {
    const pending = Promise.withResolvers<string | null>();
    getAppVersion.mockReturnValueOnce(pending.promise);
    await renderSection();
    await act(async () => root!.unmount());
    root = null;
    await act(async () => pending.resolve("0.9.0"));
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([
    ["zh", "手动查询新版本", "版本服务暂不可用，可继续使用当前版本"],
    ["en", "look for a new version manually", "The version service is temporarily unavailable"],
    ["ko", "수동으로 확인하세요", "버전 서비스를 일시적으로 사용할 수 없습니다"],
  ])("localizes the settings and failure in %s", async (language, manual, failure) => {
    await i18n.changeLanguage(language);
    invoke.mockRejectedValueOnce(new Error("offline"));
    await renderSection();
    expect(container.textContent).toContain(manual);
    await check();
    expect(container.textContent).toContain(failure);
    expect(container.textContent).not.toMatch(/settings\.update\w+/);
    expectDownloadHidden();
  });

  it.each([zh, en, ko])("keeps locale titles tied to the installed build version", (resource) => {
    expect(resource.common.appTitle).toBe(`V& Code v${APP_VERSION}`);
    expect(resource.changelog.title).toBe(`V& Code v${APP_VERSION}`);
    expect(JSON.stringify(resource)).not.toMatch(/V& Code v0\.[23]\.0/);
  });
});
