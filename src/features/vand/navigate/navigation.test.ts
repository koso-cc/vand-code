import { describe, expect, it } from "vitest";
import { parseLocation } from "./navigation";

const root = "D:\\Projects\\Vand";

describe("parseLocation", () => {
  it.each([
    ["src/main.ts:42", "src/main.ts", 42],
    ["d:\\projects\\VAND\\src\\有 空格.md:5", "src/有 空格.md", 5],
    ["D:/Projects/Vand/İ.ts:2", "İ.ts", 2],
    ["./src/main.ts", "src/main.ts", undefined],
    ["./a:5", "a", 5],
  ])("resolves %s inside a Windows workspace", (input, relative, line) => {
    expect(parseLocation(root, input)).toEqual({ location: { relative, line } });
  });

  it("handles a drive root and preserves case rules for POSIX", () => {
    expect(parseLocation("D:\\", "d:/app.ts:9").location).toEqual({ relative: "app.ts", line: 9 });
    expect(parseLocation("/repo", "/Repo/app.ts:9").error).toBe("outsideWorkspace");
    expect(parseLocation("/", "/repo/app.ts:9").location).toEqual({ relative: "repo/app.ts", line: 9 });
  });

  it.each([
    "../secret.ts", "src/../secret.ts", "src\\.. \\secret.ts", "src/./file.ts",
    "src//file.ts", "src/file.ts/", "src/file.ts.", "src/file.ts ", "src/CON.txt", "src/NUL .txt",
    "D:relative.ts", "D:12", "\\\\?\\D:\\Projects\\Vand\\file.ts", "src/<file.ts", "src/a\u0000.ts",
  ])("rejects an unsafe or ambiguous path %j", (input) => {
    expect(parseLocation(root, input)).toEqual({ error: "invalidPath" });
  });

  it.each(["0", "-2", "1.5", "1e2", "", "9007199254740992", "4:3", "hiddenStream"])(
    "rejects the line suffix %j", (suffix) => {
      expect(parseLocation(root, "src/main.ts:" + suffix)).toEqual({ error: "invalidLine" });
    },
  );

  it.each(["D:/Projects/Vand-extra/main.ts", "C:/Projects/Vand/main.ts", "\\src\\main.ts", "//host/share/main.ts"])(
    "refuses absolute paths outside the supplied workspace %s", (input) => {
      expect(parseLocation(root, input)).toEqual({ error: "outsideWorkspace" });
    },
  );
});
