import { invoke } from "@tauri-apps/api/core";
import type { Asset } from "./studio";

/** Binary IPC keeps an audio buffer out of JSON and out of localStorage. */
export function capturePacket(email: string, data: Uint8Array) {
  const owner = new TextEncoder().encode(email);
  if (!owner.length || owner.length > 320 || !data.byteLength) throw Error("media_invalid_request");
  if (data.byteLength > 20 * 1024 * 1024) throw Error("media_too_large");
  const packet = new Uint8Array(2 + owner.length + data.byteLength);
  new DataView(packet.buffer).setUint16(0, owner.length);
  packet.set(owner, 2);
  packet.set(data, 2 + owner.length);
  return packet;
}

export function capture(email: string, data: Uint8Array) {
  return invoke<Asset>("vand_media_capture", capturePacket(email, data));
}

export async function videoFrame(player: HTMLVideoElement) {
  const { videoWidth: w, videoHeight: h } = player;
  if (!w || !h || player.readyState < 2 || player.seeking) throw Error("media_invalid_frame");
  player.pause();
  const scale = Math.min(1, 3840 / Math.max(w, h));
  const frame = document.createElement("canvas");
  frame.width = Math.max(1, Math.round(w * scale));
  frame.height = Math.max(1, Math.round(h * scale));
  const ctx = frame.getContext("2d");
  if (!ctx) throw Error("media_invalid_frame");
  ctx.drawImage(player, 0, 0, frame.width, frame.height);
  const jpeg = await new Promise<Blob | null>(resolve => frame.toBlob(resolve,"image/jpeg",0.95));
  if (!jpeg) throw Error("media_invalid_frame");
  return new Uint8Array(await jpeg.arrayBuffer());
}
