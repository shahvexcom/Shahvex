'use strict';
/** Each three-second window starts after playback and restarts on customer speech. */
class ConversationSilence {
 constructor(windows=[3000,3000,3000,3000,500]){this.windows=windows;this.reset();}
 reset(){this.quietSince=undefined;this.checks=0;}
 speech(){this.reset();}
 finish(){this.checks=this.windows.length-1;this.quietSince=undefined;}
 tick(now,blocked){
  if(blocked){this.quietSince=undefined;return;}
  if(this.checks>=this.windows.length)return;
  if(this.quietSince===undefined){this.quietSince=now;return;}
  if(now-this.quietSince<this.windows[this.checks])return;
  this.quietSince=undefined;return ++this.checks;
 }
}

class CustomerSilence {
  constructor(timeoutMs = 20000) {
    this.timeoutMs = timeoutMs;
    this.reset();
  }
  reset() {
    this.elapsed = 0;
    this.waitingSince = undefined;
    this.recoveryAttempted = false;
    this.continuationAttempted = false;
  }
  speech() { this.reset(); }
  pause(now) {
    if (this.waitingSince === undefined) return;
    this.elapsed += now - this.waitingSince;
    this.waitingSince = undefined;
  }
  tick(now, blocked) {
    if (blocked) {
      this.pause(now);
      return;
    }
    this.waitingSince ??= now;
    const elapsed = this.elapsed + now - this.waitingSince;
    if (elapsed >= this.timeoutMs) return 'timeout';
    if (elapsed >= 15000 && this.recoveryAttempted && !this.continuationAttempted) {
      this.continuationAttempted = true;
      this.pause(now);
      return 'continue';
    }
    if (elapsed >= 10000 && !this.recoveryAttempted) {
      this.recoveryAttempted = true;
      this.pause(now);
      return 'recover';
    }
  }
}
class DiagnosticSilence extends CustomerSilence {
  constructor(waits=[15,6,5]){super();this.waits=waits.map(n=>n*1000);}
  reset() {
    super.reset();
    this.step = 0;
  }
  tick(now, blocked) {
    if (blocked) {
      this.pause(now);
      return;
    }
    if (this.step >= 3) return;
    this.waitingSince ??= now;
    if (this.elapsed + now - this.waitingSince < this.waits[this.step]) return;
    this.elapsed = 0;
    this.waitingSince = undefined;
    return ++this.step;
  }
}

module.exports = {ConversationSilence, CustomerSilence, DiagnosticSilence};
