import { describe, expect, it } from "vitest";
import type { Profile } from "../billing";
import { buildDirectorBoard, directorOffers, directorPrice, parseDirectorDraft } from "./director-core";

const profile: Profile = {
  email: "director@example.test", group_id: 7, group_name: "Text", group_ids: [7],
  group_names: ["Text"], expires_at: "2099-01-01T00:00:00Z",
};
const models = { models: [
  { slug: "vendor/text-model", input_modalities: ["text", "image"] },
  { slug: "embed-1", input_modalities: ["text"] },
  { slug: "gpt-image-1" },
  { slug: "speech-model", input_modalities: ["audio"] },
  { slug: "private-text", input_modalities: ["text"] },
] };
const textModel = { name: "vendor/text-model", pricing: { billing_mode: "token", input_price: 0.000003, output_price: 0.000005 } };
const plaza = { groups: [
  { id: 7, name: "Public label", rate_multiplier: 2, models: [textModel,
    { name: "gpt-image-1" }, { name: "embed-1" }, { name: "speech-model" }, { name: "plaza-only" }] },
  { id: 8, name: "Other group", models: [textModel] },
] };
const draft = { title: "Café", shots: [
  { title: "Door", imagePrompt: "Amber light through the window", videoPrompt: "Camera pushes in" },
  { title: "Cup", imagePrompt: "A cup on the table ☕", videoPrompt: "" },
] };

describe("storyboard routes", () => {
  it("requires an authorized named group and a text model in the native catalog", () => {
    const offers = directorOffers(profile, models, plaza);
    expect(offers.map(({ group, groupName, model }) => ({ group, groupName, model }))).toEqual([
      { group: 7, groupName: "Text", model: "vendor/text-model" },
    ]);
    expect(directorPrice(offers[0])).toEqual({ input: "¥6.00", output: "¥10.00" });
    const duplicate = directorOffers(profile, models, { groups: [{ ...plaza.groups[0], models: [textModel, textModel] }] });
    expect(duplicate).toHaveLength(1);
    expect(directorPrice(duplicate[0])).toBeUndefined();
    expect(directorOffers({ ...profile, expires_at: "2000-01-01" }, models, plaza)).toEqual([]);
    expect(directorOffers({ ...profile, group_ids: [7, 7] }, models, plaza)).toEqual([]);
  });
});

describe("storyboard review and canvas", () => {
  it("bounds the shape and field lengths without damaging valid Unicode", () => {
    expect(parseDirectorDraft(draft, 2)).toEqual(draft);
    expect(parseDirectorDraft(draft, 1)).toBeUndefined();
    expect(parseDirectorDraft({ ...draft, shots: Array(7).fill(draft.shots[0]) })).toBeUndefined();
    expect(parseDirectorDraft({ ...draft, title: "🙂".repeat(31) })).toBeUndefined();
    expect(parseDirectorDraft({ ...draft, title: "Bad\u0000title" })).toBeUndefined();
    expect(parseDirectorDraft({ ...draft, title: "Bad\u202etitle" })).toBeUndefined();
    expect(parseDirectorDraft({ ...draft, shots: [{ ...draft.shots[0], videoPrompt: [] }] })).toBeUndefined();
    expect(parseDirectorDraft({ ...draft, shots: [{ ...draft.shots[0], group: 8 }] })).toBeUndefined();
    expect(parseDirectorDraft({ ...draft, shots: [{ ...draft.shots[0], imagePrompt: " " }] })).toBeUndefined();
  });

  it("creates a fresh graph with a first-frame reference for every video and no generation state", () => {
    const board = buildDirectorBoard(draft);
    expect(board.name).toBe("Café");
    expect(board.nodes.map(node => node.data.kind)).toEqual(["prompt", "image", "video", "prompt", "image"]);
    const [prompt, image, video, stillPrompt, still] = board.nodes;
    expect(prompt.data.text).toBe("Door\nAmber light through the window");
    expect(video.data.text).toBe("Camera pushes in");
    expect(board.edges.map(edge => [edge.source, edge.target])).toEqual([
      [prompt.id, image.id], [prompt.id, video.id], [image.id, video.id], [stillPrompt.id, still.id],
    ]);
    expect(board.nodes.every(node => !node.data.model && !node.data.group && !node.data.run && !node.data.asset)).toBe(true);
    expect(buildDirectorBoard(draft).id).not.toBe(board.id);
  });
});
