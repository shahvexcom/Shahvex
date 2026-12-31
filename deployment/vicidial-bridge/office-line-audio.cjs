'use strict';

// Incoming AudioSocket PCM only. A 100 ms window separates the two ringback
// frequencies and keeps classification independent of the socket packet size.
const size=800;
const frequencies=[350,440,480,620,880,960,845,848,850,900,1000,1050,1100,1200,1400,2100];
const coefficients=frequencies.map(hz=>2*Math.cos(2*Math.PI*hz/8000));
function power(samples,coefficient,energy){
  let a=0,b=0;
  for(let i=0;i<size;i++){
    const next=samples[i]+coefficient*a-b;
    b=a;a=next;
  }
  return 2*(a*a+b*b-coefficient*a*b)/(size*energy);
}

function lineAudio(){
  const samples=new Int16Array(size);
  let index=0,previous='',run=0,audible=0,windows=0,busyBursts=0,lastBusy=0;
  function window(){
    windows++;
    let energy=0;
    for(let i=0;i<size;i++)energy+=samples[i]*samples[i];
    let kind='';
    if(energy>size*120**2){
      const levels=coefficients.map(c=>power(samples,c,energy));
      const pair=(a,b)=>levels[a]>.16&&levels[b]>.16&&levels[a]+levels[b]>.82;
      if(pair(1,2)||pair(4,5))kind='ringback';
      else if(pair(0,1))kind='dial_tone';
      else if(pair(2,3))kind='busy';
      else {
        const tone=levels.findIndex((v,i)=>i>=6&&v>.72);
        if(tone>=0)kind=frequencies[tone]===2100?'fax':'beep'+(frequencies[tone]<=850?850:frequencies[tone]);
        else audible++;
      }
    }
    run=kind===previous?run+1:1;
    previous=kind;
    if(kind==='busy'&&run===2){
      busyBursts=windows-lastBusy>=4&&windows-lastBusy<=14?busyBursts+1:1;
      lastBusy=windows;
      if(busyBursts>=3)return 'busy';
    }
    if((kind==='ringback'||kind==='dial_tone'||kind==='fax')&&run>=8)return kind;
    if(kind.startsWith('beep')&&audible>=10&&run>=3)return 'greeting_beep';
  }
  return pcm=>{
    for(let i=0;i+1<pcm.length;i+=2){
      samples[index++]=pcm.readInt16LE(i);
      if(index===size){
        index=0;
        const result=window();
        if(result)return result;
      }
    }
  };
}
module.exports={lineAudio};
