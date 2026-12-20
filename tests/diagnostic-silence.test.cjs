const test = require('node:test');
const assert = require('node:assert/strict');
const {DiagnosticSilence} = require('../gateway/conversation-silence.cjs');

test('diagnostic silence waits 15, 6 and 5 seconds excluding playback', () => {
  const clock = new DiagnosticSilence();
  assert.equal(clock.tick(0, false), undefined);
  assert.equal(clock.tick(14999, false), undefined);
  assert.equal(clock.tick(15000, false), 1);
  clock.tick(17000, true);
  clock.tick(19000, false);
  assert.equal(clock.tick(24999, false), undefined);
  assert.equal(clock.tick(25000, false), 2);
  clock.tick(27000, false);
  assert.equal(clock.tick(31999, false), undefined);
  assert.equal(clock.tick(32000, false), 3);
  assert.equal(clock.tick(50000, false), undefined);
  clock.speech();
  clock.tick(52000, false);
  assert.equal(clock.tick(67000, false), 1);
});
