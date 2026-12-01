const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { connect } = require('node:net');
const { randomUUID } = require('node:crypto');
const { createBridge, signature, packet } = require('../deployment/vicidial-bridge/server.cjs');

test('shared bridge prepares each route and signs the audio callback for its connection', async () => {
  const primary = randomUUID();
  const secondary = randomUUID();
  const secret = 'shared-bridge-fixture-secret-0123456789';
  const spoolDir = mkdtempSync(join(tmpdir(), 'shared-bridge-'));
  const audioUuid = '3601' + randomUUID().slice(4);
  let observeConnection;
  const observed = new Promise(resolve => { observeConnection = resolve; });
  const bridge = createBridge({
    siteUrl: 'https://example.test',
    connectionId: primary,
    sharedRoutes: [{ connectionId: secondary, prefix: '3601', remoteUser: '2001' }],
    secret,
    spoolDir,
    logger: () => {},
    resolveRegistration: async (uuid, _signal, connectionId) => {
      assert.equal(connectionId, secondary);
      return { uuid, audioUuid: uuid, agentUser: '2001', externalCallId: 'direct-' + uuid.replaceAll('-', '') };
    },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.action === 'connected') observeConnection(init.headers['x-shahvex-connection']);
      return Response.json({}, { status: 409 });
    },
  });
  let socket;
  try {
    bridge.control.listen(0, '127.0.0.1');
    bridge.audio.listen(0, '127.0.0.1');
    await Promise.all([once(bridge.control, 'listening'), once(bridge.audio, 'listening')]);
    async function prepare(connectionId, remoteUser) {
      const body = JSON.stringify({ connectionId, remoteUser });
      const time = String(Date.now());
      const result = await fetch('http://127.0.0.1:' + bridge.control.address().port + '/prepare', {
        method: 'POST',
        body,
        headers: { 'x-shahvex-timestamp': time, 'x-shahvex-signature': signature(secret, time, 'POST', '/prepare', body) },
      });
      await result.arrayBuffer();
      return result.status;
    }
    assert.equal(await prepare(primary, '78621'), 200);
    assert.equal(await prepare(secondary, '2001'), 200);
    assert.equal(await prepare(primary, '2001'), 400);
    assert.equal(await prepare(secondary, '78621'), 400);
    socket = connect(bridge.audio.address().port, '127.0.0.1');
    await once(socket, 'connect');
    socket.write(packet(1, Buffer.from(audioUuid.replaceAll('-', ''), 'hex')));
    const signal = AbortSignal.timeout(2000);
    const timeout = once(signal, 'abort').then(() => { throw Error('No signed connected callback'); });
    assert.equal(await Promise.race([observed, timeout]), secondary);
  } finally {
    socket?.destroy();
    bridge.close();
    rmSync(spoolDir, { recursive: true, force: true });
  }
});
