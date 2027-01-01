'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const sourcePath = path.join(process.cwd(), 'Dawn-Watch-v03-artplayer.html');
let html = fs.readFileSync(sourcePath, 'utf8');
const marker = 'var GN=["All"';
assert(html.includes(marker), 'Watch Page catalogue injection point was not found');
html = html.replace(marker,
  'S[0][0]="One Piece";S[0].title="One Piece";S[0].anilistId=21;' + marker);
const fixturePath = path.join(process.cwd(), '.watch-page-browser-fixture.html');
fs.writeFileSync(fixturePath, html);

const server = http.createServer((req, res) => {
  if (req.url !== '/watch') { res.writeHead(404); res.end('Not found'); return; }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(fs.readFileSync(fixturePath));
});

(async () => {
  await new Promise(resolve => server.listen(4173, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];
  const scriptResponses = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('requestfailed', request => failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
  page.on('response', response => { if (/raw.githubusercontent.com|cdn.jsdelivr.net/.test(response.url())) scriptResponses.push({ url: response.url(), status: response.status() }); });
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });

  try {
    console.log('Opening isolated Watch Page Chromium fixture with One Piece / AniList 21.');
    await page.goto('http://127.0.0.1:4173/watch', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() =>
      typeof window.YozoraStreamOrchestrator === 'function' &&
      typeof window.YozoraPlayback === 'function' &&
      document.querySelector('#watch.on'), null, { timeout: 90000 });
    const globals = await page.evaluate(() => ({ stream: typeof window.YozoraStreamOrchestrator, playback: typeof window.YozoraPlayback, resolver: typeof window.YozoraAniZipIdentityResolver }));
    console.log('Browser globals:', JSON.stringify(globals));
    console.log('Script responses:', JSON.stringify(scriptResponses));
    assert.equal(globals.stream, 'function', 'Yozora stream engine script did not register');
    assert.equal(globals.playback, 'function', 'Yozora playback script did not register');
    console.log('PASS browser page boot + playback engine scripts loaded');

    await page.waitForFunction(() => {
      const v = document.querySelector('#art video');
      const status = document.querySelector('#stream-status');
      return (v && (v.readyState >= 2 || v.error)) ||
        (status && status.getAttribute('data-state') === 'bad');
    }, null, { timeout: 240000 });

    const initial = await page.evaluate(() => {
      const v = document.querySelector('#art video');
      return {
        title: document.querySelector('#ttl')?.textContent,
        status: document.querySelector('#stream-status')?.textContent,
        state: document.querySelector('#stream-status')?.getAttribute('data-state'),
        hasVideo: !!v,
        readyState: v ? v.readyState : -1,
        currentTime: v ? v.currentTime : 0,
        duration: v ? v.duration : 0,
        mediaError: v && v.error ? { code: v.error.code, message: v.error.message } : null
      };
    });
    console.log('Initial browser playback:', JSON.stringify(initial));
    assert(initial.hasVideo, 'Watch Page did not create a browser video element: ' + initial.status);
    assert.equal(initial.state, 'good', 'Provider resolution did not reach a good state: ' + initial.status);
    assert(initial.readyState >= 2, 'Browser video did not reach HAVE_CURRENT_DATA; media error: ' + JSON.stringify(initial.mediaError));

    await page.locator('#nx').click();
    await page.waitForFunction(() => document.querySelector('#ttl')?.textContent.startsWith('E2'));
    console.log('PASS Next episode control updates episode selection');

    await page.locator('#lg button[data-l="Dub"]').click();
    await page.waitForFunction(() => document.querySelector('#lg button[data-l="Dub"]')?.classList.contains('on'));
    console.log('PASS Dub audio-mode control updates selected mode');

    const episodeCount = await page.locator('#weps .ep').count();
    assert(episodeCount > 2, 'Watch Page episode list did not render selectable episodes');
    await page.locator('#weps .ep[data-i="2"]').click();
    await page.waitForFunction(() => document.querySelector('#ttl')?.textContent.startsWith('E3'));
    console.log('PASS episode-list selection updates to episode 3');

    const finalState = await page.evaluate(() => ({
      title: document.querySelector('#ttl')?.textContent,
      dubSelected: document.querySelector('#lg button[data-l="Dub"]')?.classList.contains('on'),
      status: document.querySelector('#stream-status')?.textContent,
      pageErrors: window.__browserTestPageErrors || []
    }));
    assert(finalState.dubSelected, 'Dub selection did not remain active after episode selection');
    assert.deepEqual(pageErrors, [], 'Uncaught browser JavaScript errors: ' + pageErrors.join(' | '));
    console.log('PASS no uncaught page errors');
    console.log('BROWSER WATCH PAGE TEST PASSED');
  } catch (error) {
    console.error('BROWSER WATCH PAGE TEST FAILED:', error.stack || error);
    console.error('Browser diagnostics:', JSON.stringify({
      pageErrors, consoleErrors: consoleErrors.slice(-25), failedRequests: failedRequests.slice(-25), scriptResponses,
      status: await page.locator('#stream-status').textContent().catch(() => ''),
      title: await page.locator('#ttl').textContent().catch(() => '')
    }, null, 2));
    process.exitCode = 1;
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    try { fs.unlinkSync(fixturePath); } catch (_) {}
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
