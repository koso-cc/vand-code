import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildCollectionInsertion, collectionKey, collectWorks, matchesCollection, readCollection, setCollectionFlag,
  updateCollection, type CollectionEntry,
} from "./collection-core";
import { inputs, link, mayConnect, tile, type Asset, type Board, type Job } from "./studio";

vi.mock("@/lib/notifications", () => ({ notifyTurnComplete: vi.fn(), notifyTurnError: vi.fn() }));

const image: Asset = { id: "ref-image", mime: "image/png", bytes: 124 };
const audio: Asset = { id: "take-two", mime: "audio/wav", bytes: 350 };
const video: Asset = { id: "intro", mime: "video/mp4", bytes: 480 };
const origin = { x: 300, y: 400 };
const emptyBoard: Board = { id: "target", name: "Destination", nodes: [], edges: [] };

beforeEach(() => localStorage.clear());

describe("canvas collection", () => {
  it("deduplicates outputs, indexes all tracks and preserves their source canvas information", () => {
    const boards = [
      { ...emptyBoard, id: "source", name: "雨夜", nodes: [tile("asset", origin, { asset: image })] },
      { ...emptyBoard, id: "reuse", name: "Sequence", nodes: [tile("asset", origin, { asset: image })] },
    ];
    const job: Job = {
      id: "completed", status: "completed", board: "source", node: "node", created: 10, cost: "",
      request: { kind: "image", group: 15, model: "Model A", references: [], prompt: "Neon rain\nBlue reflections" },
      asset: image,
    };
    const jobs: Job[] = [job, { ...job, id: "album", asset: audio, tracks: [audio, { ...audio, id: "take-three" }] }];
    const result = collectWorks(boards, jobs, [image, audio, video]);
    expect(result).toHaveLength(4);
    expect(result[0]).toMatchObject({ id: "asset:ref-image", name: "Neon rain", boards: ["雨夜", "Sequence"], model: "Model A" });
    expect(result.map(work => work.asset.id)).toContain("take-three");
    expect(matchesCollection("ＢＬＵＥ 雨夜", "active", undefined, [result[0].text, ...result[0].boards])).toBe(true);
    expect(matchesCollection("neon desert", "active", undefined, [result[0].text])).toBe(false);
  });

  it("stores account-local entries and keeps favorite status through archive and restore", () => {
    const key = collectionKey(" Alice@Example.org ");
    const entry: CollectionEntry = { id: "entry:one", category: "scene", name: "Studio", text: "Warm lights" };
    updateCollection(key, data => ({ ...data, entries: [entry] }));
    updateCollection(key, data => setCollectionFlag(data, entry.id, "favorite", true));
    updateCollection(key, data => setCollectionFlag(data, entry.id, "archived", true));
    const archived = readCollection(collectionKey("alice@example.org"));
    expect(archived.entries).toEqual([entry]);
    expect(matchesCollection("", "favorites", archived.flags[entry.id], [])).toBe(false);
    expect(matchesCollection("", "archived", archived.flags[entry.id], [])).toBe(true);
    updateCollection(key, data => setCollectionFlag(data, entry.id, "archived", false));
    expect(matchesCollection("", "favorites", readCollection(key).flags[entry.id], [])).toBe(true);
    expect(readCollection(collectionKey("bob@example.org"))).toEqual({ entries: [], flags: {} });
  });

  it("keeps invalid stored data intact when a write arrives", () => {
    const key = collectionKey("alice@example.org");
    const raw = '{"entries":[],"flags":{"asset:foo":{"archived":"false"}}}';
    localStorage.setItem(key, raw);
    expect(() => updateCollection(key, data => setCollectionFlag(data, "asset:foo", "favorite", true))).toThrow();
    expect(localStorage.getItem(key)).toBe(raw);
  });

  it("retains a saved work and its searchable source when its original canvas is removed", () => {
    const key = collectionKey("alice@example.org");
    const source = { ...emptyBoard, name: "Storyboard", nodes: [tile("asset", origin, { asset: image, text: "Blue coat" })] };
    const [work] = collectWorks([source], [], []);
    updateCollection(key, data => setCollectionFlag(data, work.id, "archived", true, work));
    const { savedWorks, flags } = readCollection(key);
    expect(collectWorks([], [], [], savedWorks)).toEqual([work]);
    expect(collectWorks([], [], [image], savedWorks)).toEqual([work]);
    expect(matchesCollection("storyboard", "archived", flags[work.id], work.boards)).toBe(true);
  });
});

describe("collection graph insertion", () => {
  it("creates separate image and text nodes connected to a new generator", () => {
    const result = buildCollectionInsertion(emptyBoard, origin, { asset: image, text: "Blue coat" }, { mode: "new", kind: "image" })!;
    const [imageNode, prompt, target] = result.nodes;
    expect(result.focusId).toBe(target.id);
    expect(result.edges).toEqual([link(imageNode.id, target.id), link(prompt.id, target.id)]);
    expect(new Set(result.nodes.map(node => `${node.position.x}/${node.position.y}`)).size).toBe(3);
    const board = { ...emptyBoard, nodes: result.nodes, edges: [] };
    expect(result.edges.every(edge => mayConnect(board, edge.source, edge.target))).toBe(true);
    expect(inputs({ ...board, edges: result.edges }, target, [])).toEqual({ prompt: "Blue coat", references: [image.id], missing: false });
  });

  it("attaches to an existing grouped target and keeps media incompatible with audio or music out of edges", () => {
    const frame = { ...tile("group", { x: 800, y: 500 }), style: { width: 740, height: 500 } };
    const target = { ...tile("video", { x: 360, y: 30 }, { text: "Pull back" }), parentId: frame.id };
    const audioTarget = tile("audio", { x: 50, y: 20 });
    const board = { ...emptyBoard, nodes: [frame, target, audioTarget] };
    const result = buildCollectionInsertion(board, origin, { asset: image, text: "A lantern" }, { mode: "existing", id: target.id })!;
    expect(result.nodes).toHaveLength(2);
    expect(result.edges.map(edge => edge.target)).toEqual([target.id, target.id]);
    expect(result.nodes[0].position.y).toBeGreaterThan(frame.position.y + frame.style.height);
    expect(inputs({ ...board, nodes: [...board.nodes, ...result.nodes], edges: result.edges }, target, [])).toEqual({
      prompt: "A lantern\nPull back", references: [image.id], missing: false,
    });
    expect(buildCollectionInsertion(board, origin, { asset: image, text: "" }, { mode: "existing", id: audioTarget.id })).toBeUndefined();
    expect(buildCollectionInsertion(board, origin, { asset: video, text: "" }, { mode: "new", kind: "video" })).toBeUndefined();
    expect(buildCollectionInsertion(board, origin, { asset: audio, text: "" }, { mode: "standalone" })?.nodes[0].data.asset).toEqual(audio);
    expect(buildCollectionInsertion(board, origin, { text: "Read aloud" }, { mode: "existing", id: audioTarget.id })?.edges).toHaveLength(1);
    expect(buildCollectionInsertion(board, origin, { text: "Read aloud" }, { mode: "existing", id: "gone" })).toBeUndefined();
  });
});
