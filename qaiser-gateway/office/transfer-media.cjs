'use strict';

// Observe incoming AudioSocket packets before queued turn processing. Neither
// outbound playback nor zero-length heartbeats prove the caller is present.
function transferMedia(socket, now = Date.now) {
  let ended = false, lastFrame = -Infinity, lastSignal = -Infinity;
  function observe(type, pcm) {
    if (type === 0 || type === 0xff) ended = true;
    if (type !== 0x10 || !pcm.length || pcm.length % 2) return;
    lastFrame = now();
    let energy = 0;
    for (let i = 0; i < pcm.length; i += 2) {
      energy += pcm.readInt16LE(i) ** 2;
    }
    // About -50 dBFS. A quiet line can still be connected, so reject only
    // the handoff and let the existing conversation fallback handle it.
    if (energy >= 100 ** 2 * (pcm.length / 2)) lastSignal = lastFrame;
  }
  function blocked() {
    if (ended || socket.destroyed || socket.readableEnded || !socket.readable)
      return 'customer_media_closed';
    const at = now();
    if (at - lastFrame >= 1500) return 'customer_media_missing';
    if (at - lastSignal >= 3000) return 'customer_media_quiet';
    return null;
  }
  return {observe, blocked};
}
module.exports = {transferMedia};
