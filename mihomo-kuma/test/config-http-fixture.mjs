import http from 'node:http';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';

// Hold three random loopback ports while loading modules with an isolated config.
const servers = [];
let store;
function get(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, {headers, agent:false}, response => {
      let body = '';
      response.on('data', chunk => { body += chunk; });
      response.on('error', reject);
      response.on('end', () => resolve({status:response.statusCode, body}));
    });
    request.on('error', reject);
  });
}
try {
  for (let index = 0; index < 3; index++) {
    const server = http.createServer();
    servers.push(server);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
  }
  const [web, subscriptions, publication] = servers.map(server => server.address().port);
  await fs.writeFile(process.env.NETWORK_MONITOR_CONFIG, JSON.stringify({ports:{web, subscriptions, publication}}));
  const {PORT, createServer} = await import('../stability-server.mjs');
  const {StabilityStore} = await import('../stability-store.mjs');
  const {subscriptionRequest} = await import('../subscription-api.mjs');
  const {Publication, PUBLICATION_PORT} = await import('../publication.mjs');
  assert.equal(PORT, web);
  assert.equal(PUBLICATION_PORT, publication);
  store = new StabilityStore(':memory:');
  const webServer = createServer(store, {chainReader:() => ({})});
  servers[0].on('request', (req, res) => webServer.emit('request', req, res));
  servers[1].on('request', (req, res) => {
    assert.equal(req.headers.host, '127.0.0.1:' + subscriptions);
    assert.equal(req.headers['x-subscription-control'], '1');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({sources:[]}));
  });
  const exporter = {publishedLast:{output:'proxies: []\n'}};
  const pub = await new Publication('.', exporter, {vault:{read:async () => ({}), write:async () => {}}}).init();
  const publicationServer = pub.server();
  servers[2].on('request', (req, res) => publicationServer.emit('request', req, res));
  assert.equal((await subscriptionRequest('/status')).status, 200);
  const response = await get('http://127.0.0.1:' + web + '/api/subscriptions');
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body), {sources:[]});
  assert.ok(pub.links().local.startsWith('http://127.0.0.1:' + publication + '/chain.yaml?token='));
  assert.equal((await get(pub.links().local)).body, exporter.publishedLast.output);
  const denied = await get(pub.links().local, {Host:'untrusted.invalid'});
  assert.equal(denied.status, 404);
  const crossOrigin = await get(pub.links().local, {Origin:'https://example.test'});
  assert.equal(crossOrigin.status, 404);
  console.log('CUSTOM_PORTS_OK');
} finally {
  await Promise.all(servers.map(server => new Promise(resolve => {
    server.closeAllConnections();
    server.close(resolve);
  })));
  store?.close();
}
