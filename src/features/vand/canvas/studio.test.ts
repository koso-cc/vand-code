// @vitest-environment jsdom
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { createStudio, duplicateSelection, inputs, mayConnect, newBoard, toggleFrame, type Request } from "./studio";

vi.mock("@tauri-apps/api/core",()=>({invoke:vi.fn()}));
vi.mock("@/lib/notifications",()=>({notifyTurnComplete:vi.fn(async()=>{}),notifyTurnError:vi.fn(async()=>{})}));
const native=vi.mocked(invoke);
const req:Request={group:15,kind:"image",prompt:"ocean",model:"gpt-image-2",references:[]};
beforeEach(()=>{localStorage.clear();native.mockReset()});
afterEach(()=>{vi.restoreAllMocks()});

describe("creative boards",()=>{
  it("supports prompt → image → video and refuses missing references, duplicates and loops",()=>{
    const b=newBoard("A"),[text,image,video]=b.nodes;
    text.data.text=" ocean ";image.data.text="blue";
    expect(inputs(b,image,[]).prompt).toBe("ocean\nblue");
    expect(inputs(b,video,[]).missing).toBe(true);
    image.data.asset={id:"a",bytes:120,mime:"image/png"};
    expect(inputs(b,video,[]).references).toEqual(["a"]);
    expect(mayConnect(b,text.id,image.id)).toBe(false);
    expect(mayConnect(b,text.id,video.id)).toBe(true);
    expect(mayConnect(b,video.id,image.id)).toBe(false);
    video.data.kind="image";
    expect(mayConnect(b,video.id,image.id)).toBe(false);
  });
  it("copies graph references and preserves absolute coordinates when ungrouping",()=>{
    const b=newBoard("B"),ids=b.nodes.map(n=>n.id);
    const group=toggleFrame(b,ids,"new");
    const copy=duplicateSelection(group,[group.nodes[0].id]);
    expect(copy.nodes).toHaveLength(8);
    expect(copy.edges).toHaveLength(4);
    expect(copy.edges[2].source).toBe(copy.nodes[5].id);
    expect(toggleFrame(group,[group.nodes[0].id],"").nodes.map(n=>n.position)).toEqual(b.nodes.map(n=>n.position));
  });
  it("blocks repeated clicks and resumes by GET only with the same account",async()=>{
    const a=createStudio("a@local","A"),b=a.lib().boards[0];
    native.mockResolvedValueOnce({taskId:"task-1"});
    const submit=()=>a.submit(b.id,b.nodes[1].id,req,"fee");
    await Promise.all([submit(),submit()]);
    expect(native).toHaveBeenCalledTimes(1);
    expect(native).toHaveBeenCalledWith("vand_media_submit",{email:"a@local",request:req});
    expect(createStudio("b@local","B").lib().jobs).toHaveLength(0);
    const resumed=createStudio("a@local","C");
    native.mockResolvedValueOnce({status:"completed",asset:{id:"asset-id",mime:"image/png",bytes:24}});
    const job=resumed.lib().jobs[0];
    await Promise.all([resumed.poll(job),resumed.poll(job)]);
    expect(native).toHaveBeenCalledTimes(2);
    expect(native).toHaveBeenLastCalledWith("vand_media_poll",{email:"a@local",kind:"image",taskId:"task-1"});
    const lib=createStudio("a@local","A").lib();
    expect(inputs(lib.boards[0],lib.boards[0].nodes[2],lib.jobs).references).toEqual(["asset-id"]);
  });
  it("preserves an interrupted submission without resending a paid request",async()=>{
    const s=createStudio("a@local","new"), b=s.lib().boards[0];
    native.mockRejectedValueOnce("media_submit_uncertain");
    const promise=s.submit(b.id,b.nodes[1].id,req,"fee");
    const restart=createStudio("a@local","new");
    expect(restart.lib().jobs[0].status).toBe("uncertain");
    await promise;
    expect(s.lib().jobs[0].status).toBe("uncertain");
    restart.tick();s.tick();expect(native).toHaveBeenCalledTimes(1);
  });
  it("will not send if the preflight journal cannot be written",async()=>{
    const s=createStudio("a@local","new"), b=s.lib().boards[0];
    vi.spyOn(Storage.prototype,"setItem").mockImplementation(()=>{throw Error("full")});
    expect(await s.submit(b.id,b.nodes[1].id,req,"fee")).toBe(false);
    expect(native).not.toHaveBeenCalled();
    expect(s.lib().jobs).toHaveLength(0);
  });
  it("keeps pending jobs after an outage, with a safe expiry state",async()=>{
    const s=createStudio("a@local","new"),b=s.lib().boards[0];
    native.mockResolvedValueOnce({taskId:"job"}).mockRejectedValueOnce("network").mockResolvedValueOnce({status:"expired"});
    await s.submit(b.id,b.nodes[1].id,req,"fee");
    await s.poll(s.lib().jobs[0]);
    expect(s.state.getState().offline).toHaveLength(1);
    await s.poll(s.lib().jobs[0]);
    expect(s.lib().jobs[0].status).toBe("expired");
    expect(s.state.getState().offline).toHaveLength(0);
  });
});
