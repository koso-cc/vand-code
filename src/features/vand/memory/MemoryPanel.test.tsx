import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n";
import type { Profile } from "../billing";
import { MemoryPanel } from "./MemoryPanel";
import { memoryKey, packageSizeLimit } from "./memory-data";

const profile: Profile = {
  email: "user@example.test", group_id: 1, group_name: "Personal", expires_at: "2099-01-01",
};
const workspace = "D:\\Projects\\demo";
const onInsert = vi.fn();
const onClose = vi.fn();
const props = { workspace, profile, sessionId: null, supportsImages: false, onInsert, onClose };
const storageKey = memoryKey(profile.email, workspace)!;
let container: HTMLDivElement;
let root: Root;
let language: string;

async function render(overrides: Partial<React.ComponentProps<typeof MemoryPanel>> = {}) {
  await act(async () => root.render(<MemoryPanel {...props} {...overrides} />));
}

function button(label: string) {
  const target = [...container.querySelectorAll("button")].find((item) => item.textContent === label);
  if (!target) throw new Error("Missing button " + label);
  return target;
}

function field(label: string) {
  const target = [...container.querySelectorAll("label")].find((item) => item.textContent === label)?.control;
  if (!(target instanceof HTMLTextAreaElement)) throw new Error("Missing textarea " + label);
  return target;
}

async function click(label: string) {
  await act(async () => button(label).click());
}

async function edit(label: string, value: string) {
  const textarea = field(label);
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function metadata(contents: string, name = "package.json") {
  return Object.assign(new File([contents], name), { text: vi.fn(async () => contents) });
}

async function select(file: File) {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  await act(async () => {
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.removeItem(storageKey);
  onInsert.mockClear();
  onClose.mockClear();
  language = i18n.language;
  await i18n.changeLanguage("zh");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  await i18n.changeLanguage(language);
});

describe("MemoryPanel", () => {
  it("inserts the exact preview into a new conversation's draft without saving or calling close", async () => {
    await render();
    expect(button("插入会话草稿").disabled).toBe(true);
    await edit("技术栈", " React \nTypeScript ");
    await edit("项目规范", "<img src=x onerror=example()>");
    await edit("协作偏好", "先写测试");
    const preview = container.querySelector("pre");
    expect(preview?.textContent).toBe("## 项目记忆\n\n### 技术栈\nReact \nTypeScript\n\n### 项目规范\n<img src=x onerror=example()>\n\n### 协作偏好\n先写测试");
    expect(preview?.querySelector("img")).toBeNull();
    await click("插入会话草稿");
    expect(onInsert).toHaveBeenCalledExactlyOnceWith(preview?.textContent);
    expect(onClose).not.toHaveBeenCalled();
    expect(localStorage.getItem(storageKey)).toBeNull();
  });

  it("shares saved memory across sessions and isolates projects and accounts", async () => {
    await render();
    await edit("技术栈", "React");
    await click("保存");
    expect(container.textContent).toContain("已保存项目记忆");
    await edit("技术栈", "Unsaved");
    await render({ sessionId: "existing-session", supportsImages: true });
    expect(field("技术栈").value).toBe("React");
    await render({ workspace: workspace + "-other", sessionId: "existing-session" });
    expect(field("技术栈").value).toBe("");
    await edit("技术栈", "Vue");
    await click("保存");
    await render({ profile: { ...profile, email: "other@example.test" }, sessionId: "existing-session" });
    expect(field("技术栈").value).toBe("");
    await edit("技术栈", "Svelte");
    await click("保存");
    await render();
    expect(field("技术栈").value).toBe("React");
    await edit("项目规范", "Unsaved");
    await click("清除记忆");
    await click("取消");
    expect(document.activeElement).toBe(button("清除记忆"));
    expect(field("项目规范").value).toBe("Unsaved");
    expect(localStorage.getItem(storageKey)).toContain("React");
    await click("清除记忆");
    await click("确认清除");
    expect(container.textContent).toContain("已清除项目记忆");
    expect(document.activeElement).toBe(field("技术栈"));
    expect(field("技术栈").value).toBe("");
    expect(field("项目规范").value).toBe("");
    expect(localStorage.getItem(storageKey)).toBeNull();
    await render({ workspace: workspace + "-other" });
    expect(field("技术栈").value).toBe("Vue");
    await render({ profile: { ...profile, email: "other@example.test" } });
    expect(field("技术栈").value).toBe("Svelte");
  });

  it("blocks obvious credentials and keeps the previous saved memory intact", async () => {
    await render();
    await edit("技术栈", "React");
    await click("保存");
    await edit("项目规范", "VAND_API_KEY = demo-secret");
    expect(field("项目规范").getAttribute("aria-invalid")).toBe("true");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("可能包含凭据");
    expect(container.querySelector("pre")).toBeNull();
    expect(button("保存").disabled).toBe(true);
    expect(button("插入会话草稿").disabled).toBe(true);
    await click("保存");
    await click("插入会话草稿");
    expect(onInsert).not.toHaveBeenCalled();
    expect(localStorage.getItem(storageKey)).toBe(JSON.stringify({ stack: "React", guidelines: "", preferences: "" }));
    await edit("项目规范", "通过环境变量配置 API 密钥");
    expect(button("保存").disabled).toBe(false);
    expect(container.querySelector("pre")?.textContent).toContain("通过环境变量配置 API 密钥");
  });

  it("leaves edits available after a storage failure and allows retrying", async () => {
    await render();
    await edit("技术栈", "React");
    const failingWrite = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("full"); });
    await click("保存");
    expect(failingWrite).toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("无法保存");
    expect(field("技术栈").value).toBe("React");
    expect(localStorage.getItem(storageKey)).toBeNull();
    await click("保存");
    expect(localStorage.getItem(storageKey)).toContain("React");
    vi.spyOn(Storage.prototype, "removeItem").mockImplementationOnce(() => { throw new Error("unavailable"); });
    await click("清除记忆");
    await click("确认清除");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("无法清除");
    expect(field("技术栈").value).toBe("React");
    expect(localStorage.getItem(storageKey)).toContain("React");
  });

  it("fails closed on invalid stored content and empty scopes", async () => {
    localStorage.setItem(storageKey, JSON.stringify({ stack: "sk-abcdefghijklmnopqrstuvwxyz", guidelines: "", preferences: "" }));
    await render();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("无法读取");
    expect(field("技术栈").value).toBe("");
    expect(button("插入会话草稿").disabled).toBe(true);
    await render({ workspace: "" });
    expect(container.textContent).toContain("请先登录并打开项目");
    expect(container.querySelector("textarea")).toBeNull();
  });

  it("adds only confirmed allowlisted names to the unsaved technology field", async () => {
    await render();
    await edit("技术栈", "React");
    const file = metadata(JSON.stringify({
      scripts: { build: "example-script" },
      description: "private project details",
      dependencies: { react: "example-value", "private-dependency": "example-url" },
      devDependencies: { typescript: "example-version" },
    }));
    await select(file);
    expect(file.text).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("TypeScript");
    expect(container.textContent).not.toMatch(/example-|private project|private-dependency/);
    expect(field("技术栈").value).toBe("React");
    expect(container.querySelector("pre")?.textContent).not.toContain("TypeScript");
    await click("加入技术栈");
    expect(field("技术栈").value).toBe("React\nTypeScript");
    expect(localStorage.getItem(storageKey)).toBeNull();
    await click("保存");
    expect(localStorage.getItem(storageKey)).toBe(JSON.stringify({ stack: "React\nTypeScript", guidelines: "", preferences: "" }));
  });

  it("rejects unexpected, oversized or malformed metadata and ignores outdated reads", async () => {
    await render();
    const wrongFile = metadata("secret content", ".env");
    await select(wrongFile);
    expect(wrongFile.text).not.toHaveBeenCalled();
    expect(container.textContent).toContain("请选择当前项目的 package.json");
    const largeFile = metadata(" ".repeat(packageSizeLimit + 1));
    await select(largeFile);
    expect(largeFile.text).not.toHaveBeenCalled();
    expect(container.textContent).toContain("不能超过 256 KB");
    await select(metadata("{"));
    expect(container.textContent).toContain("无法读取有效的 package.json");
    const pending = metadata("");
    let finish!: (value: string) => void;
    pending.text.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await select(pending);
    expect(container.textContent).toContain("正在识别技术名");
    await select(metadata('{"dependencies":{"vue":"1"}}'));
    await act(async () => finish('{"dependencies":{"react":"1"}}'));
    await click("加入技术栈");
    expect(field("技术栈").value).toBe("Vue");
  });

  it("updates the UI and insertion headings in all three languages", async () => {
    await render();
    await edit("技术栈", "React");
    await act(async () => { await i18n.changeLanguage("en"); });
    expect(container.querySelector("pre")?.textContent).toBe("## Project memory\n\n### Technology stack\nReact");
    await act(async () => { await i18n.changeLanguage("ko"); });
    await click("대화 초안에 삽입");
    expect(onInsert).toHaveBeenCalledExactlyOnceWith("## 프로젝트 메모리\n\n### 기술 스택\nReact");
  });
});
