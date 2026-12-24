import { describe, expect, it } from "vitest";
import { emptyMemory, isCredentialLike, memoryFieldLimit, memoryIssue, memoryKey, packageCandidates } from "./memory-data";

describe("project memory input", () => {
  it.each([
    "sk-abcdefghijklmnopqrstuvwxyz",
    "ghp_exampleabcdefghijklmnop",
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    "Bearer demo-example-token",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.example",
    "https://user:password@example.test/service",
    '"SERVICE_CLIENT_SECRET": "example"',
    " `NPM_TOKEN` = example",
    "数据库密钥：示例",
    "비밀번호: 예시",
  ])("rejects credential-like text %#", (text) => {
    expect(isCredentialLike(text)).toBe(true);
  });

  it("accepts ordinary technical guidance and bounds each field", () => {
    expect(memoryIssue({ stack: "React + TypeScript", guidelines: "Use env vars for API keys", preferences: "명령 실행 전 확인" })).toBeNull();
    expect(memoryIssue({ ...emptyMemory, stack: "x".repeat(memoryFieldLimit + 1) })).toBe("tooLong");
  });

  it("normalizes the email and preserves the workspace as a separate key component", () => {
    expect(memoryKey(" A@example.test ", "D:/demo")).toBe(memoryKey("a@example.test", "D:/demo"));
    expect(memoryKey("a@example.test", "D:/demo")).not.toBe(memoryKey("a@example.test", "D:/demo/other"));
    expect(memoryKey("a:b", "c")).not.toBe(memoryKey("a", "b:c"));
    expect(memoryKey("", "D:/demo")).toBeNull();
    expect(memoryKey("a@example.test", " ")).toBeNull();
  });
});

describe("manually selected package metadata", () => {
  it("returns fixed display names only, deduplicated across dependency sections", () => {
    const contents = '\uFEFF' + JSON.stringify({
      name: "vue",
      private: true,
      scripts: { eslint: "example" },
      dependencies: { react: "https://example.test/example-value", internal: "vite" },
      devDependencies: { react: "example", typescript: "example" },
      peerDependencies: { next: "example" },
      optionalDependencies: JSON.parse('{"vitest":"example","__proto__":{"express":"example"}}'),
    });
    expect(packageCandidates(contents)).toEqual(["TypeScript", "React", "Next.js", "Vitest"]);
    expect(packageCandidates('{"dependencies":["react"],"scripts":{"vite":"example"}}')).toEqual([]);
    expect(() => packageCandidates("null")).toThrow();
  });
});
