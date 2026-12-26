// @vitest-environment jsdom
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { capturePacket } from "./capture";
import { tile } from "./studio";
import { createStudio, duplicateSelection, inputs, mayConnect, newBoard, toggleFrame, type Request } from "./studio";

vi.mock("@tauri-apps/api/core",()=>({invoke:vi.fn()}));
vi.mock("@/lib/notifications",()=>({notifyTurnComplete:vi.fn(async()=>{}),notifyTurnError:vi.fn(async()=>{})}));
const native=vi.mocked(invoke);
const req:Request={group:15,kind:"image",prompt:"ocean",model:"gpt-image-2",references:[]};
beforeEach(()=>{localStorage.clear();native.mockReset()});
afterEach(()=>{vi.restoreAllMocks()});

describe("creative boards",()=>{
  it("persists local speech without creating a chargeable job or polling on reload",async()=>{
    const s=createStudio("a@local","A"), b=s.lib().boards[0];
    const clip=tile("audio",{x:0,y:0});
    b.nodes.push(clip);
    expect(mayConnect(b,b.nodes[1].id,clip.id)).toBe(false);
    expect(mayConnect(b,b.nodes[0].id,clip.id)).toBe(true);
    const work=vi.fn(async()=>({mime:"audio/wav",id:"voice",bytes:2048}));
    const make=()=>s.renderLocal(b.id,clip.id,"audio","sample","voice",{rate:1},work);
    await Promise.all([make(),make()]);
    expect(work).toHaveBeenCalledTimes(1);
    const restored=createStudio("a@local","A");
    restored.tick();
    expect(restored.lib().jobs[0]).toMatchObject({status:"completed",asset:{id:"voice"},local:{rate:1}});
    expect(native).not.toHaveBeenCalled();
  });
  it("keeps all cloud tracks across restarts without repeating the music POST",async()=>{
    const s=createStudio("a@local","A"), b=s.lib().boards[0];
    const music=tile("music",{x:1,y:2});
    b.nodes.push(music);
    const r:Request={kind:"music",prompt:"mock",group:15,model:"suno-v6",audioOptions:{instrumental:true},references:[]};
    expect(await s.submit(b.id,music.id,{...r,group:12},"")).toBe(false);
    const tracks=["one","two"].map(id=>({id,bytes:100,mime:"audio/mpeg"}));
    native.mockResolvedValueOnce("permit-music").mockResolvedValueOnce({taskId:"job_1"}).mockResolvedValueOnce({status:"completed",asset:tracks[0],tracks});
    await s.submit(b.id,music.id,r,"fee");
    const resume=createStudio("a@local","A");
    await resume.poll(resume.lib().jobs[0]);
    const done=createStudio("a@local","A");
    done.tick();
    expect(done.lib().jobs[0].tracks).toEqual(tracks);
    expect(native.mock.calls.map(c=>c[0])).toEqual(["vand_media_approve","vand_media_submit","vand_media_poll"]);
  });
  it("frames local binary captures using the UTF-8 byte count",()=>{
    const packet=capturePacket("文@x",new Uint8Array([12,56]));
    expect([...packet.slice(0,2)]).toEqual([0,5]);
    expect([...packet.slice(7)]).toEqual([12,56]);
    expect(()=>capturePacket("",new Uint8Array([1]))).toThrow();
    expect(()=>capturePacket("a@x",new Uint8Array(20*1024*1024+1))).toThrow();
  });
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
    native.mockResolvedValueOnce("permit-1").mockResolvedValueOnce({taskId:"task-1"});
    const submit=()=>a.submit(b.id,b.nodes[1].id,req,"fee");
    await Promise.all([submit(),submit()]);
    expect(native.mock.calls.filter(([cmd])=>cmd==="vand_media_submit")).toHaveLength(1);
    expect(native).toHaveBeenCalledWith("vand_media_submit",{email:"a@local",request:req,approvalToken:"permit-1"});
    expect(createStudio("b@local","B").lib().jobs).toHaveLength(0);
    const resumed=createStudio("a@local","C");
    native.mockResolvedValueOnce({status:"completed",asset:{id:"asset-id",mime:"image/png",bytes:24}});
    const job=resumed.lib().jobs[0];
    await Promise.all([resumed.poll(job),resumed.poll(job)]);
    expect(native.mock.calls.filter(([cmd])=>cmd==="vand_media_poll")).toHaveLength(1);
    expect(native).toHaveBeenLastCalledWith("vand_media_poll",{email:"a@local",kind:"image",taskId:"task-1"});
    const lib=createStudio("a@local","A").lib();
    expect(inputs(lib.boards[0],lib.boards[0].nodes[2],lib.jobs).references).toEqual(["asset-id"]);
  });
  it("preserves an interrupted submission without resending a paid request",async()=>{
    const s=createStudio("a@local","new"), b=s.lib().boards[0];
    let rejectSubmit!:(reason?:unknown)=>void;
    native.mockImplementation((cmd:string)=>cmd==="vand_media_approve"
      ? Promise.resolve("permit-2")
      : new Promise((_,reject)=>{rejectSubmit=reject}));
    const promise=s.submit(b.id,b.nodes[1].id,req,"fee");
    await vi.waitFor(()=>expect(s.lib().jobs).toHaveLength(1));
    const restart=createStudio("a@local","new");
    expect(restart.lib().jobs[0].status).toBe("uncertain");
    rejectSubmit("media_submit_uncertain");
    await promise;
    expect(s.lib().jobs[0].status).toBe("uncertain");
    restart.tick();s.tick();expect(native.mock.calls.filter(([cmd])=>cmd==="vand_media_submit")).toHaveLength(1);
  });
  it("will not send if the preflight journal cannot be written",async()=>{
    const s=createStudio("a@local","new"), b=s.lib().boards[0];
    native.mockResolvedValueOnce("permit-3");
    vi.spyOn(Storage.prototype,"setItem").mockImplementation(()=>{throw Error("full")});
    expect(await s.submit(b.id,b.nodes[1].id,req,"fee")).toBe(false);
    expect(native.mock.calls.filter(([cmd])=>cmd==="vand_media_submit")).toHaveLength(0);
    expect(s.lib().jobs).toHaveLength(0);
  });
  it("keeps pending jobs after an outage, with a safe expiry state",async()=>{
    const s=createStudio("a@local","new"),b=s.lib().boards[0];
    native.mockResolvedValueOnce("permit-4").mockResolvedValueOnce({taskId:"job"}).mockRejectedValueOnce("network").mockResolvedValueOnce({status:"expired"});
    await s.submit(b.id,b.nodes[1].id,req,"fee");
    await s.poll(s.lib().jobs[0]);
    expect(s.state.getState().offline).toHaveLength(1);
    await s.poll(s.lib().jobs[0]);
    expect(s.lib().jobs[0].status).toBe("expired");
    expect(s.state.getState().offline).toHaveLength(0);
  });
});
