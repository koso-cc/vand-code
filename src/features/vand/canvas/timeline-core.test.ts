import { describe, expect, it } from "vitest";
import { addClip, boardShots, checkList, emptyEdit, layout, moveClip, timeLabel } from "./timeline-core";
import { createStudio, newBoard, type Job } from "./studio";

const image={id:"image",bytes:22,mime:"image/png"},video={id:"movie",bytes:33,mime:"video/mp4"};
const audio={id:"audio",bytes:20,mime:"audio/wav"};
const assets=[image,video,audio];
const first=addClip(image),second=addClip(video,undefined,5);
const voice=addClip(audio,"voice",12,1);
const list={...emptyEdit(),clips:[first,voice,second]};

describe("timeline",()=>{
  it("joins shots frame accurately and keeps the sound start independent",()=>{
    expect(layout(list).frames).toBe(192);
    expect(layout(list).clips.map(c=>c.start)).toEqual([0,1,3]);
    const moved=moveClip(list,second.id,-1);
    expect(layout(moved).clips.map(c=>c.start)).toEqual([0,1,5]);
    expect(moveClip(list,first.id,-1)).toBe(list);
    expect(timeLabel(72.5)).toEqual("01:12.5");
    expect(checkList(list,assets)).toBeUndefined();
  });
  it("prevents ambiguous captions, allows adjacent boundaries",()=>{
    const caption=addClip(undefined,undefined,2,0,"第一幕");
    const next=addClip(undefined,undefined,1,1.99,"第二幕");
    const cut={...list,clips:[...list.clips,caption,next]};
    expect(checkList(cut,assets)).toBeUndefined();
    next.start=1.8;
    expect(checkList(cut,assets)).toBe("overlap");
    next.text=" ";
    expect(checkList(cut,assets)).toBe("needCaption");
  });
  it("guards timing, invalid state, missing sources and limits",()=>{
    expect(checkList(emptyEdit(),assets)).toBe("needPicture");
    expect(checkList(list,[image,audio])).toBe("missingClip");
    expect(checkList({...list,clips:[first,{...second,seconds:118}]},assets)).toBe("tooLong");
    expect(checkList({...list,clips:[first,{...voice,start:3}]},assets)).toBe("outside");
    for(const change of [{seconds:NaN},{seconds:0},{gain:151},{trim:-1}]){
      expect(checkList({...list,clips:[{...first,...change}]},assets)).toBe("badList");
    }
    expect(checkList({...list,clips:Array.from({length:49},()=>addClip(image))},assets)).toBe("badList");
  });
  it("uses a completed video instead of its input still",()=>{
    const b=newBoard("shots");
    b.nodes[1].data.run="first";
    b.nodes[2].data.run="second";
    const jobs=[{id:"first",asset:image},{id:"second",asset:video}] as Job[];
    expect(boardShots(b,jobs)).toEqual([video]);
    expect(boardShots(b,jobs.slice(0,1))).toEqual([image]);
  });
  it("persists the edit for the same account only",()=>{
    const email="editor@local",studio=createStudio(email,"project");
    studio.save({...studio.lib(),boards:[{...studio.lib().boards[0],editList:list,favorite:true}]});
    expect(createStudio(email,"other").lib().boards[0]).toMatchObject({editList:list,favorite:true});
    expect(createStudio("another@local","empty").lib().boards[0].editList).toBeUndefined();
  });
});
