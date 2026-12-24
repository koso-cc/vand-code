import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { planAssignments, type PlannedAssignment } from "./planner";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const invokeMock = vi.mocked(invoke);
const input = {
  goal: "Document the workflow",
  model: "vendor/model",
  provider: "vand-group-21",
  email: "test@example.invalid",
  locale: "en-US",
};

describe("team planner", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("invokes only the draft command and sends only the five planner fields", async () => {
    const draft: PlannedAssignment[] = [
      { role: "other", prompt: "Write the documentation", dependsOn: [] },
      { role: "review", prompt: "Review the documentation", dependsOn: [0] },
    ];
    invokeMock.mockResolvedValueOnce(draft);
    const callerContext = { ...input, workspace: "private", files: ["private"], history: ["private"] };

    await expect(planAssignments(callerContext)).resolves.toEqual(draft);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("vand_team_plan", input);
  });

  it("passes the default automatic group selector through unchanged", async () => {
    const auto = { ...input, provider: "vand-auto" };
    invokeMock.mockResolvedValueOnce([
      { role: "frontend", prompt: "Update the view", dependsOn: [] },
      { role: "tests", prompt: "Test the view", dependsOn: [0] },
    ]);

    await planAssignments(auto);
    expect(invokeMock).toHaveBeenCalledExactlyOnceWith("vand_team_plan", auto);
  });

  it("propagates a native rejection without retrying or launching tasks", async () => {
    const error = "VandProtocolError: invalid team draft";
    invokeMock.mockRejectedValueOnce(error);

    await expect(planAssignments(input)).rejects.toBe(error);
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });
});
