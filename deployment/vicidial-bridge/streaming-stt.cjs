'use strict';

const http = require('node:http');

function createStreamingRecognizer(port) {
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error('Invalid isolated streaming STT port');
  }
  const agent = new http.Agent({keepAlive: true, maxSockets: 64});
  return () => {
    let request;
    const result = new Promise(resolve => {
      request = http.request({
        hostname: '127.0.0.1', port, path: '/stream-pcm', method: 'POST', agent,
        headers: {'Content-Type': 'application/octet-stream', 'Transfer-Encoding': 'chunked'},
      }, response => {
        if (response.statusCode !== 200) {
          response.resume();
          resolve({error: 'streaming_http_' + response.statusCode});
          return;
        }
        let json = '';
        response.setEncoding('utf8');
        response.on('data', chunk => {
          json += chunk;
          if (json.length > 16384) request.destroy();
        });
        response.on('error', () => resolve({error: 'streaming_response_error'}));
        response.on('end', () => {
          try { resolve({heard: JSON.parse(json)}); }
          catch { resolve({error: 'streaming_invalid_response'}); }
        });
      });
      request.on('error', () => resolve({error: 'streaming_transport_error'}));
      request.on('close', () => resolve({error: 'streaming_closed'}));
    });
    return {
      write(pcm) { if (!request.destroyed) request.write(pcm); },
      finish() {
        if (!request.destroyed) {
          request.end();
          request.setTimeout(3000, () => request.destroy());
        }
        return result;
      },
      abort() { request.destroy(); },
    };
  };
}

module.exports = {createStreamingRecognizer};
