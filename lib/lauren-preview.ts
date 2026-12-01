import "server-only";
import { engine } from "./agent-test";
import { laurenPlayback, previewLines } from "../gateway/lauren-playback.cjs";

export async function renderLaurenPreview(text:string,speed:number,requestSignal:AbortSignal) {
  const signal=AbortSignal.any([requestSignal,AbortSignal.timeout(45_000)]);
  const lines=previewLines(text) as {text:string;delivery:string}[];
  if (!lines.length || lines.length>16) throw Error("Enter up to 16 short lines.");
  const chunks:Buffer[]=[];
  let bytes=0;
  for(const line of lines){
    signal.throwIfAborted();
    const response=await laurenPlayback(engine,speed,line.delivery)(8767,"/stream",{
      method:"POST",headers:{"content-type":"application/json"},signal,
      body:JSON.stringify({text:line.text,voice_id:"lauren"}),
    });
    if(!response.ok||!response.body||response.headers.get("x-audio-format")!=="pcm_s16le"||
       response.headers.get("x-sample-rate")!=="24000"||response.headers.get("x-channels")!=="1") {
      await response.body?.cancel();
      throw Error("Lauren audio is unavailable.");
    }
    for await(const chunk of response.body as unknown as AsyncIterable<Uint8Array>){
      bytes+=chunk.length;
      if(bytes>4_000_000)throw Error("Preview is too long.");
      chunks.push(Buffer.from(chunk));
    }
  }
  if(!bytes||bytes%2)throw Error("Lauren returned invalid audio.");
  const wav=Buffer.alloc(44);
  wav.write("RIFF");wav.writeUInt32LE(bytes+36,4);wav.write("WAVEfmt ",8);
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(24000,24);wav.writeUInt32LE(48000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);
  wav.write("data",36);wav.writeUInt32LE(bytes,40);
  return new Response(new Uint8Array(Buffer.concat([wav,...chunks])),{
    headers:{"Content-Type":"audio/wav","Cache-Control":"private, no-store",
      "X-Lauren-Delivery":[...new Set(lines.map(line=>line.delivery))].join(", ")},
  });
}
