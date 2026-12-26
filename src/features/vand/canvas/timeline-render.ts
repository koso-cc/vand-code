import { invoke } from "@tauri-apps/api/core";
import { ALL_FORMATS, AudioBufferSink, AudioBufferSource, BufferSource, BufferTarget, CanvasSink,
  CanvasSource, Input, Mp4OutputFormat, Output, StreamTarget, canEncodeAudio, canEncodeVideo } from "mediabunny";
import { FPS, checkList, layout, type EditList } from "./timeline-core";
import type { Asset } from "./studio";

const RATE=48000;
const DIMENSIONS={"16:9":[1280,720],"9:16":[720,1280],"1:1":[720,720]};
type Scene=ReturnType<typeof layout>["clips"][number];
const read=(email:string,id:string)=>invoke<ArrayBuffer>("vand_media_read",{email,id});
const input=(bytes:ArrayBuffer)=>new Input({source:new BufferSource(bytes),formats:ALL_FORMATS});
function check(active:AbortSignal){if(active.aborted) throw Error("cancelled")}

export async function probe(email:string,a:Asset) {
  if(a.mime.startsWith("image/"))return 3;
  const src=input(await read(email,a.id));
  try{
    const track=a.mime.startsWith("audio/")?await src.getPrimaryAudioTrack():await src.getPrimaryVideoTrack();
    if(!track||!await track.canDecode())throw Error("decode");
    const length=await track.computeDuration()-await track.getFirstTimestamp();
    if(!Number.isFinite(length)||length<1/FPS)throw Error("decode");
    return length;
  }finally{src.dispose()}
}

// Decode just the selected intervals into one bounded stereo mix. Reuse the
// video timeline origin so an audio stream that starts late stays in sync.
async function soundtrack(email:string, clips:Scene[],duration:number,assets:Asset[],active:AbortSignal) {
  let mix:AudioBuffer|undefined;
  for(const clip of clips){
    check(active);
    const a=assets.find(a=>a.id===clip.asset);
    if(!clip.gain||!a||a.mime.startsWith("image/"))continue;
    const src=input(await read(email,a.id));
    try{
      const track=await src.getPrimaryAudioTrack();
      if(!track&&clip.lane==="picture")continue;
      if(!track||!await track.canDecode())throw Error("decode");
      const origin=await (await src.getPrimaryVideoTrack()??track).getFirstTimestamp();
      const begin=origin+clip.trim, end=begin+Math.min(duration-clip.start,clip.seconds);
      let samples=0;
      for await(const {buffer,timestamp} of new AudioBufferSink(track).buffers(begin,end)){
        check(active);
        mix??=new AudioBuffer({length:Math.round(duration*RATE),sampleRate:RATE,numberOfChannels:2});
        const first=Math.max(0,Math.round((timestamp-begin)*RATE));
        const last=Math.min(Math.round((end-begin)*RATE),Math.round((timestamp+buffer.duration-begin)*RATE));
        const base=Math.round(clip.start*RATE);
        for(let channel=0;channel<2;channel++){
          const src=buffer.getChannelData(Math.min(channel,buffer.numberOfChannels-1)),dest=mix.getChannelData(channel);
          for(let i=first;i<last;i++){
            const at=Math.max(0,Math.min(src.length-1,(i/RATE+begin-timestamp)*buffer.sampleRate));
            const index=Math.floor(at),next=Math.min(src.length-1,index+1);
            dest[base+i]+=(src[index]+(src[next]-src[index])*(at-index))*clip.gain/100;
          }
        }
        samples+=Math.max(0,last-first);
      }
      if(!samples&&clip.lane!=="picture")throw Error("trimError");
    }finally{src.dispose()}
  }
  if(mix){
    let peak=1;
    for(let c=0;c<2;c++)for(const s of mix.getChannelData(c))peak=Math.max(peak,Math.abs(s));
    if(peak>1)for(let c=0;c<2;c++){
      const data=mix.getChannelData(c);
      for(let i=0;i<data.length;i++)data[i]/=peak;
    }
  }
  return mix;
}

function subtitle(ctx:CanvasRenderingContext2D,text:string) {
  const {width:w,height:h}=ctx.canvas;
  const size=Math.round(Math.min(w,h)*.051);
  ctx.font="600 "+size+"px system-ui, sans-serif";
  ctx.textAlign="center";
  ctx.lineJoin="round";
  ctx.lineWidth=size*.16;
  ctx.fillStyle="white";ctx.strokeStyle="#000d";
  const lines:string[]=[];
  let line="";
  for(const char of text.trim()){
    if(char==="\n"||ctx.measureText(line+char).width>w*.89){
      lines.push(line);line="";
    }
    if(char!=="\n")line+=char;
  }
  lines.push(line);
  if(lines.length*size*1.28>h*.8)throw Error("captionLong");
  lines.forEach((line,i)=>{
    const y=h*.92-(lines.length-1-i)*size*1.28;
    ctx.strokeText(line,w/2,y);ctx.fillText(line,w/2,y);
  });
}

async function* frames(email:string,a:Asset,shot:Scene,width:number,height:number,active:AbortSignal) {
  const bytes=await read(email,a.id);
  if(a.mime.startsWith("image/")){
    const image=await createImageBitmap(new Blob([bytes],{type:a.mime}));
    try{for(let i=0;i<shot.frames;i++)yield image}finally{image.close()}
    return;
  }
  const src=input(bytes);
  try{
    const track=await src.getPrimaryVideoTrack();
    if(!track||!await track.canDecode())throw Error("decode");
    const first=await track.getFirstTimestamp()+shot.trim;
    if(first+(shot.frames-1)/FPS>=await track.computeDuration())throw Error("trimError");
    const sink=new CanvasSink(track,{width,height,fit:"contain",poolSize:2});
    const times=Array.from({length:shot.frames},(_,i)=>first+i/FPS);
    for await(const frame of sink.canvasesAtTimestamps(times)){
      check(active);
      if(!frame)throw Error("decode");
      yield frame.canvas;
    }
  }finally{src.dispose()}
}

export async function renderMovie(email:string,edit:EditList,assets:Asset[],preview:boolean,
  active:AbortSignal,progress:(percent:number)=>void) {
  const error=checkList(edit,assets);
  if(error)throw Error(error);
  const plan=layout(edit);
  const [width,height]=DIMENSIONS[edit.ratio].map(n=>preview?n/2:n);
  const bitrate=preview?800000:3200000;
  if(!await canEncodeVideo("avc",{width,height,bitrate}))throw Error("encoder");
  check(active);
  const token=preview?null:await invoke<string|null>("vand_movie_start",{email});
  if(!preview&&!token)return;
  let written=0,committed=false;
  let output:Output|undefined;
  try{
    const audio=await soundtrack(email,plan.clips,plan.seconds,assets,active);
    if(audio&&!await canEncodeAudio("aac",{numberOfChannels:2,sampleRate:RATE,bitrate:128000}))throw Error("aac");
    check(active);
    const target=token?new StreamTarget(new WritableStream({
      async write({position,data}){
        check(active);
        if(position!==written||token.length!==36)throw Error("writeError");
        const packet=new Uint8Array(40+data.length);
        packet.set(new TextEncoder().encode(token));
        new DataView(packet.buffer).setUint32(36,position);
        packet.set(data,40);
        await invoke("vand_movie_write",packet);
        written+=data.length;
      },
    }),{chunked:true,chunkSize:512*1024}):new BufferTarget();
    output=new Output({format:new Mp4OutputFormat({fastStart:"fragmented"}),target});
    const canvas=document.createElement("canvas");
    canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext("2d",{alpha:false});
    if(!ctx)throw Error("encoder");
    const video=new CanvasSource(canvas,{codec:"avc",bitrate,keyFrameInterval:1});
    output.addVideoTrack(video,{frameRate:FPS});
    const sound=audio?new AudioBufferSource({codec:"aac",bitrate:128000}):undefined;
    if(sound)output.addAudioTrack(sound);
    await output.start();
    let index=0;
    const captions=plan.clips.filter(c=>c.lane==="caption");
    for(const shot of plan.clips.filter(c=>c.lane==="picture")){
      const a=assets.find(a=>a.id===shot.asset)!;
      for await(const frame of frames(email,a,shot,width,height,active)){
        check(active);
        ctx.fillStyle="#000";ctx.fillRect(0,0,width,height);
        const scale=Math.min(width/frame.width,height/frame.height),w=frame.width*scale,h=frame.height*scale;
        ctx.drawImage(frame,(width-w)/2,(height-h)/2,w,h);
        const caption=captions.find(c=>c.frame<=index&&index<c.frame+c.frames);
        if(caption)subtitle(ctx,caption.text);
        if(sound&&audio&&index%FPS===0){
          const offset=index/FPS*RATE;
          const block=new AudioBuffer({length:Math.min(RATE,audio.length-offset),sampleRate:RATE,numberOfChannels:2});
          for(let ch=0;ch<2;ch++)block.getChannelData(ch).set(audio.getChannelData(ch).subarray(offset,offset+block.length));
          await sound.add(block);
        }
        await video.add(index/FPS,1/FPS);
        index++;
        if(index%4===0)progress(Math.floor(99*index/plan.frames));
      }
    }
    if(index!==plan.frames)throw Error("decode");
    video.close();sound?.close();
    check(active);
    await output.finalize();
    check(active);
    if(target instanceof BufferTarget){
      if(!target.buffer)throw Error("writeError");
      return new Blob([target.buffer],{type:"video/mp4"});
    }
    await invoke("vand_movie_finish",{token,size:written});
    committed=true;
    return true;
  }finally{
    if(output?.state==="started")await output.cancel().catch(()=>undefined);
    if(token&&!committed)await invoke("vand_movie_finish",{token,size:null});
  }
}
