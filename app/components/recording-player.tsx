"use client";

import { useEffect, useRef, useState } from "react";
import { FiDownload, FiPause, FiPlay, FiVolume2, FiVolumeX } from "react-icons/fi";

const time = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

async function recordingPeaks(src:string,signal:AbortSignal) {
  const limit=8*1024*1024;
  const response=await fetch(src,{signal});
  if(!response.ok || !response.body) return;
  if(Number(response.headers.get("content-length"))>limit) {await response.body.cancel();return;}
  const reader=response.body.getReader();
  const bytes=new Uint8Array(limit);
  let length=0;
  while(true) {
    const chunk=await reader.read();
    if(chunk.done) break;
    if(length+chunk.value.length>limit) {await reader.cancel();return;}
    bytes.set(chunk.value,length);
    length+=chunk.value.length;
  }
  if(signal.aborted || !length) return;
  const audio=new OfflineAudioContext(1,1,16000);
  const decoded=await audio.decodeAudioData(bytes.buffer.slice(0,length));
  const channels=Array.from({length:decoded.numberOfChannels},(_,index)=>decoded.getChannelData(index));
  return Array.from({length:72},(_,index)=>{
    const begin=Math.floor(index*decoded.length/72), end=Math.floor((index+1)*decoded.length/72);
    let peak=0;
    for(const channel of channels) for(let frame=begin;frame<end;frame++) peak=Math.max(peak,Math.abs(channel[frame]));
    return peak;
  });
}

export function RecordingPlayer({ src, durationHint, volumeControl = false, download }: { src: string; durationHint: number; volumeControl?:boolean; download?:string }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false), [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(durationHint), [muted, setMuted] = useState(false), [error, setError] = useState("");
  useEffect(()=>{
    const player=audio.current;
    setError(""); setPlaying(false); setPosition(0); setDuration(durationHint);
    if(player && player.getAttribute("src")!==src) player.src=src;
    return ()=>{if(player){player.pause();player.removeAttribute("src");player.load();}};
  },[src,durationHint]);
  const [waveform,setWaveform]=useState<{src:string; peaks:number[]}>();
  useEffect(()=>{
    if(!download || typeof OfflineAudioContext==="undefined") return;
    const abort=new AbortController();
    void recordingPeaks(src,abort.signal).then(peaks=>{if(peaks && !abort.signal.aborted) setWaveform({src,peaks});}).catch(()=>{});
    return ()=>abort.abort();
  },[src,download]);
  const updateDuration = () => {
    const value = audio.current?.duration;
    if (value && Number.isFinite(value)) setDuration(value);
  };
  const toggle = async () => {
    if (!audio.current) return;
    setError("");
    if (playing) audio.current.pause();
    else try { await audio.current.play(); } catch { setError("Unable to play this recording. Download it to listen."); }
  };
  return <div className={download ? "sv-record-player sv-call-player" : "sv-record-player"}>
    <audio ref={audio} src={src} preload="metadata" onLoadedMetadata={updateDuration} onDurationChange={updateDuration}
      onPlay={() => {setError("");setPlaying(true);}} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
      onTimeUpdate={() => setPosition(audio.current?.currentTime || 0)} onError={() => setError("The recording could not be played. You can still download it.")}/>
    <button type="button" className="sv-record-play" aria-label={playing ? "Pause recording" : "Play recording"} onClick={() => void toggle()}>{playing ? <FiPause/> : <FiPlay/>}</button>
    <div className="sv-record-track"><span>Conversation playback <small>{time(position)} / {time(duration)}</small></span>
      {waveform?.src===src && <svg className="sv-call-waveform" viewBox="0 0 216 32" preserveAspectRatio="none" aria-hidden="true">
        {waveform.peaks.map((peak,index)=><rect key={index} x={index*3} y={16-peak*15} width="2" height={peak*30}
          rx="1" fill={index/72 < position/duration ? "#be490e" : "#d59c75"} />)}
      </svg>}
      <input aria-label="Seek recording" type="range" min="0" max={duration || 1} step="0.1" value={Math.min(position, duration || 1)} disabled={!duration}
        onChange={e => { const value = Number(e.target.value); if (audio.current) audio.current.currentTime = value; setPosition(value); }}/>
    </div>
    {!download && <button type="button" className="sv-record-mute" aria-label={muted ? "Unmute recording" : "Mute recording"} onClick={() => { if (audio.current) audio.current.muted = !muted; setMuted(!muted); }}>{muted ? <FiVolumeX/> : <FiVolume2/>}</button>}
    {(volumeControl || download) && <label className="sv-call-volume"><FiVolume2 aria-hidden="true" /><span className="sr-only">Volume</span> <input type="range" aria-label="Recording volume" min="0" max="1" step=".05" defaultValue="1"
      onChange={event=>{if(audio.current) audio.current.volume=Number(event.target.value);}} /></label>}
    {download && <div className="sv-call-player-actions">
      <label>Speed <select aria-label="Playback speed" defaultValue="1" onChange={event=>{if(audio.current) audio.current.playbackRate=Number(event.target.value);}}>
        {[0.75,1,1.25,1.5,2].map(rate=><option value={rate} key={rate}>{rate}×</option>)}
      </select></label>
      <a href={download} className="admin-outline" aria-label="Download recording" title="Download recording" download><FiDownload /></a>
    </div>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
