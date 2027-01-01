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
  console.log('LIVE WATCH PAGE IDENTITY + PROVIDER HANDOFF PASSED');
}

main().catch(error => {
  console.error('LIVE WATCH PAGE TEST FAILED:', error && error.stack || error);
  process.exitCode = 1;
});
