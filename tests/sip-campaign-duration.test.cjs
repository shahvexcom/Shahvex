const test = require('node:test');
const assert = require('node:assert/strict');
const { campaignControls } = require('../qaiser-gateway/unified-campaign.cjs');

test('SIP respects short and long campaign durations independently of silence', () => {
  for (const maxDurationSeconds of [180, 901, 1500, 14400, 86400]) {
    assert.deepEqual(campaignControls({callControls: {maxDurationSeconds, silenceSeconds: 25}}),
      {maxCallDurationSeconds: maxDurationSeconds, silenceSeconds: 25});
  }
  assert.deepEqual(campaignControls({callControls: {maxDurationSeconds: null}}), {});
});
