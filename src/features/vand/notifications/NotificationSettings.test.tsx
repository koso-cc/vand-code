import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n";

const mocks = vi.hoisted(() => ({ permission: vi.fn(), send: vi.fn() }));
vi.mock("@/lib/notifications", () => ({
  getNotificationPermissionStatus: mocks.permission,
  sendTestNotification: mocks.send,
}));

import { NotificationSettings } from "./NotificationSettings";

let container: HTMLDivElement;
let root: Root;
let language: string;

function button(label: string) {
  return Array.from(container.querySelectorAll("button")).find((item) => item.textContent === label)!;
}

async function render(enabled = true) {
  await act(async () => root.render(<NotificationSettings enabled={enabled} />));
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  language = i18n.language;
  await i18n.changeLanguage("zh");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  mocks.permission.mockReset().mockResolvedValue("granted");
  mocks.send.mockReset().mockResolvedValue({ permission: "granted", result: "accepted" });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  await i18n.changeLanguage(language);
  vi.unstubAllGlobals();
});

describe("Windows notification settings", () => {
  it("checks permission with the master switch disabled", async () => {
    await render(false);
    expect(button("发送测试通知").disabled).toBe(true);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(container.textContent).toContain("横幅与声音由 Windows 控制");
    mocks.permission.mockResolvedValueOnce("denied");
    await act(async () => button("检查权限").click());
    expect(mocks.permission).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("通知权限未授予");
  });

  it("submits a single test per click and distinguishes acceptance from display", async () => {
    await render();
    let finish!: () => void;
    mocks.send.mockReturnValueOnce(new Promise((resolve) => {
      finish = () => resolve({ permission: "granted", result: "accepted" });
    }));
    const trigger = button("发送测试通知");
    await act(async () => {
      trigger.click();
      trigger.click();
    });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(button("正在发送…").disabled).toBe(true);
    await act(async () => finish());
    expect(container.textContent).toContain("已提交测试通知");
    expect(container.textContent).toContain("勿扰模式");
    expect(button("发送测试通知").disabled).toBe(false);
  });

  it("surfaces a test failure and keeps the controls localized", async () => {
    await i18n.changeLanguage("ko");
    mocks.send.mockResolvedValueOnce({ permission: "unavailable", result: "blocked" });
    await render();
    await act(async () => button("테스트 알림 보내기").click());
    expect(container.textContent).toContain("알림 권한을 확인할 수 없습니다");
    expect(container.textContent).toContain("테스트 알림을 보낼 수 없습니다");
  });
});
