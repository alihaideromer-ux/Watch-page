'use strict';
const assert = require('node:assert/strict');
const vm = require('node:vm');

const worker = (process.env.YOZORA_STAGING_WORKER || 'https://yozora-hls-proxy-staging.alihaideromer.workers.dev').replace(/\/+$/, '');
const engineBranch = process.env.YOZORA_ENGINE_BRANCH || 'feature/anizip-provider-identity-current-v1';
const raw = 'https://raw.githubusercontent.com/alihaideromer-ux/Yozora-Playback-Engine/' + engineBranch + '/';

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Timed out after ' + ms + 'ms')), ms);
    })
  ]).finally(() => clearTimeout(timer));
}

async function loadScript(path, context) {
  const response = await fetch(raw + path, { headers: { 'User-Agent': 'Yozora-Watch-Page-Live-Test/1.0' } });
  assert.equal(response.status, 200, 'Could not load engine script ' + path + ': HTTP ' + response.status);
  vm.runInContext(await response.text(), context, { filename: path, timeout: 15000 });
}

async function main() {
  console.log('Live Watch Page → Yozora staging integration test');
  console.log('Worker:', worker);
  const healthResponse = await fetch(worker + '/health');
  assert.equal(healthResponse.status, 200, 'Staging Worker health endpoint failed');
  const health = await healthResponse.json();
  assert.equal(health.status, 'ok', 'Staging Worker did not report healthy');
  console.log('PASS staging Worker health');

  const context = vm.createContext({
    window: {},
    fetch: (...args) => fetch(...args),
    URL,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    Date,
    console
  });
  await loadScript('src/identity/anizip-resolver.js', context);
  await loadScript('src/yozora-stream.js', context);
  const Stream = context.window.YozoraStreamOrchestrator;
  assert.equal(typeof Stream, 'function', 'Yozora stream orchestrator did not initialize');

  let sourcesEvent;
  const stream = new Stream({
    workerBase: worker,
    fetch: (...args) => fetch(...args),
    proxyBase: worker + '/proxy/stream',
    restoreSession: false,
    storage: null,
    onState: (message, kind) => console.log('[state' + (kind ? ':' + kind : '') + '] ' + message),
    onLog: message => console.log('[engine] ' + message),
    onSources: (sources, detail) => { sourcesEvent = { sources, detail }; },
    onError: error => console.log('[provider-chain] ' + error.message)
  });

  const search = await withTimeout(stream.search('One Piece'), 90000);
  const candidates = search.results || [];
  assert(candidates.length > 0, 'No catalogue/identity candidates returned for One Piece');
  const candidate = candidates.find(item => Number(item.id) === 21) ||
    candidates.find(item => Number(item.malId) === 21) ||
    candidates[0];
  console.log('Candidate:', candidate.title, '| AniList:', candidate.id || 0, '| MAL:', candidate.malId || 0, '| providers:', (candidate.providers || []).join(', '));
  const before = stream.getCanonicalIdentity(candidate);
  assert(before && before.canonicalId, 'Discovery candidate did not expose canonical identity');
  console.log('PASS discovery canonical identity:', before.canonicalId);
  const projection = stream.getProviderIdentity('Xanime', candidate);
  assert(projection && projection.ready, 'Discovery candidate did not produce a ready Xanime projection');
  console.log('PASS discovery Xanime projection:', JSON.stringify(projection.identity));

  stream.select(candidate);
  const after = stream.getCanonicalIdentity();
  assert(after && after.canonicalId === before.canonicalId, 'Canonical identity changed during selection');
  console.log('PASS discovery → selection identity continuity:', after.canonicalId);

  const resolved = await withTimeout(stream.resolve(), 180000);
  assert(sourcesEvent && Array.isArray(sourcesEvent.sources) && sourcesEvent.sources.length > 0,
    'Provider chain completed without publishing any playable source candidates');
  assert(sourcesEvent.detail && sourcesEvent.detail.provider, 'Published sources have no provider attribution');
  assert(resolved && Array.isArray(resolved.sources) && resolved.sources.length > 0,
    'Provider resolution did not return normalized sources');
  for (const source of resolved.sources) {
    assert(/^https?:\/\//i.test(source.url), 'Provider returned a non-HTTP source URL');
    assert(source.proxyBase === worker + '/proxy/stream', 'Provider source was not normalized with the staging proxy');
  }
  console.log('PASS provider resolution:', resolved.provider, '| sources:', resolved.sources.length);
  console.log('PASS source normalization and staging proxy handoff');

  const primary = resolved.sources[0];
  console.log('Testing first media candidate:', primary.type || (primary.isM3U8 ? 'hls' : 'unknown'), '|', new URL(primary.url).host);
  const proxiedUrl = primary.proxyBase + '?url=' + encodeURIComponent(primary.url) +
    (primary.referer ? '&referer=' + encodeURIComponent(primary.referer) : '');
  const mediaResponse = await withTimeout(fetch(proxiedUrl), 45000);
  assert(mediaResponse.ok, 'Staging proxy returned HTTP ' + mediaResponse.status + ' for the provider media URL');
  const mediaText = await mediaResponse.text();
  if (mediaText.replace(/^\\uFEFF/, '').trimStart().startsWith('#EXTM3U')) {
    console.log('PASS proxied HLS manifest · HTTP', mediaResponse.status);
    console.log('HLS manifest preview:', JSON.stringify(mediaText.slice(0, 1400)));
    const lines = mediaText.split(/\\r?\\n/).map(line => line.trim()).filter(Boolean);
    const firstChild = lines.find(line => !line.startsWith('#'));
    assert(firstChild, 'HLS manifest did not contain a child playlist or segment URI');
    const childUrl = new URL(firstChild, mediaResponse.url).toString();
    const childResponse = await withTimeout(fetch(childUrl), 45000);
    assert(childResponse.ok, 'Proxied HLS child playlist returned HTTP ' + childResponse.status);
    const childText = await childResponse.text();
    assert(childText.replace(/^\\uFEFF/, '').trimStart().startsWith('#EXTM3U'),
      'Proxied HLS child response was not an HLS playlist');
    console.log('PASS proxied HLS child playlist · HTTP', childResponse.status);
    const segmentPath = childText.split(/\\r?\\n/).map(line => line.trim())
      .find(line => line && !line.startsWith('#'));
    assert(segmentPath, 'HLS media playlist did not contain a segment URI');
    const segmentUrl = new URL(segmentPath, childResponse.url).toString();
    const segmentResponse = await withTimeout(fetch(segmentUrl, { headers: { Range: 'bytes=0-1023' } }), 45000);
    assert(segmentResponse.ok, 'Proxied media segment returned HTTP ' + segmentResponse.status);
    const segmentBytes = await segmentResponse.arrayBuffer();
    assert(segmentBytes.byteLength > 0, 'Proxied media segment returned an empty body');
    console.log('PASS proxied media segment · HTTP', segmentResponse.status, '| bytes:', segmentBytes.byteLength);
  } else {
    const bytes = new TextEncoder().encode(mediaText).byteLength;
    assert(bytes > 0, 'Proxied media response was empty');
    console.log('PASS proxied media response · HTTP', mediaResponse.status, '| bytes:', bytes);
  }
  console.log('LIVE WATCH PAGE IDENTITY + PROVIDER + MEDIA DELIVERY PASSED');
}

main().catch(error => {
  console.error('LIVE WATCH PAGE TEST FAILED:', error && error.stack || error);
  process.exitCode = 1;
});
