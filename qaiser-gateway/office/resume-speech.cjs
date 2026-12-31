'use strict';
// When synthesis was cancelled before the PCM tail arrived, restart at the
// interrupted clause. The bridge replays exact remaining PCM when available.
function remaining(text,playedMs){
 const parts=text.split(/(?<=[.!?,;])\s+/);
 let elapsed=0;
 for(let i=0;i<parts.length-1;i++){
   elapsed+=parts[i].split(/\s+/).length*340+130;
   if(elapsed>playedMs)return parts.slice(i).join(' ');
 }
 return parts.at(-1);
}
module.exports={remaining};
