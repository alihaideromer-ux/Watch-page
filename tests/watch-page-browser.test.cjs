'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const sourcePath = path.join(process.cwd(), 'Dawn-Watch-v03-artplayer.html');
let html = fs.readFileSync(sourcePath, 'utf8');
const marker = 'var GN=["All"';
assert(html.includes(marker), 'Watch Page catalogue injection point was not found');
html = html.replace(marker,
  'S[0][0]="One Piece";S[0].title="One Piece";S[0].anilistId=21;' + marker);

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];
  const scriptResponses = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('requestfailed', request => failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
  page.on('response', response => {
    if (/cdn.jsdelivr.net|yozora-hls-proxy-staging/.test(response.url())) {
      scriptResponses.push({ url: response.url(), status: response.status() });
    }
  });
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });

  async function waitForPlayableEpisode(label) {
    await page.waitForFunction((expected) => {
      const title = document.querySelector('#ttl')?.textContent || '';
      const video = document.querySelector('#art video');
      const status = document.querySelector('#stream-status');
      return title.startsWith(expected) && video && video.readyState >= 2 &&
        status && status.getAttribute('data-state') === 'good';
    }, label, { timeout: 90000 });
    return page.evaluate(() => {
      const video = document.querySelector('#art video');
      return { readyState: video.readyState, currentTime: video.currentTime, duration: video.duration,
        status: document.querySelector('#stream-status')?.textContent };
    });
  }

  try {
    // Serve the isolated fixture under the real GitHub Pages origin so the staging
    // Worker evaluates the same Origin header as the deployed Watch Page.
    await page.route('https://alihaideromer-ux.github.io/Watch-page/**', route =>
      route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
    console.log('Opening Chromium fixture under the Watch Page GitHub Pages origin.');
    await page.goto('https://alihaideromer-ux.github.io/Watch-page/watch', {
      waitUntil: 'domcontentloaded', timeout: 60000
    });
    await page.waitForFunction(() =>
      typeof window.YozoraStreamOrchestrator === 'function' &&
      typeof window.YozoraPlayback === 'function' &&
      typeof window.YozoraTsukiroPlayer === 'function' &&
      document.querySelector('#watch.on'), null, { timeout: 90000 });
    const globals = await page.evaluate(() => ({
      stream: typeof window.YozoraStreamOrchestrator,
      playback: typeof window.YozoraPlayback,
      sharedPlayer: typeof window.YozoraTsukiroPlayer,
      resolver: typeof window.YozoraAniZipIdentityResolver
    }));
    console.log('Browser globals:', JSON.stringify(globals));
    assert.equal(globals.sharedPlayer,'function','Shared Tsukiro player adapter did not load');
    console.log('PASS browser page boot + shared playback UI + stream engine scripts loaded');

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
    console.log('Worker responses:', JSON.stringify(scriptResponses.filter(x => /yozora-hls-proxy-staging/.test(x.url))));
    assert(initial.hasVideo, 'Watch Page did not create a browser video element: ' + initial.status);
    assert.equal(initial.state, 'good', 'Provider resolution did not reach a good state: ' + initial.status);
    assert(initial.readyState >= 2, 'Browser video did not reach HAVE_CURRENT_DATA; media error: ' + JSON.stringify(initial.mediaError));

    await page.locator('#nx').click();
    const nextPlayback = await waitForPlayableEpisode('E2');
    console.log('PASS Next episode control + new media playback:', JSON.stringify(nextPlayback));

    await page.locator('#lg button[data-l="Dub"]').click();
    await page.waitForFunction(() => document.querySelector('#lg button[data-l="Dub"]')?.classList.contains('on'));
    const dubPlayback = await waitForPlayableEpisode('E2');
    console.log('PASS Dub audio-mode control + new media playback:', JSON.stringify(dubPlayback));

    const episodeCount = await page.locator('#weps .ep').count();
    assert(episodeCount > 2, 'Watch Page episode list did not render selectable episodes');
    await page.locator('#weps .ep[data-i="2"]').click();
    const episodeThree = await waitForPlayableEpisode('E3');
    console.log('PASS episode-list selection + new media playback:', JSON.stringify(episodeThree));

    await page.evaluate(() => {
      const video = document.querySelector('#art video');
      video.currentTime = video.duration * 0.35;
    });
    await page.waitForFunction(() => {
      const video = document.querySelector('#art video');
      return video && video.duration > 0 &&
        Math.abs(video.currentTime / video.duration - 0.35) < 0.02 &&
        Math.abs((prog['0-2'] || 0) - 0.35) < 0.02;
    }, null, { timeout: 30000 });
    await page.locator('#nx').click();
    await waitForPlayableEpisode('E4');
    await page.locator('#weps .ep[data-i="2"]').click();
    await waitForPlayableEpisode('E3');
    await page.waitForFunction(() => {
      const video = document.querySelector('#art video');
      return video && video.duration > 0 && video.currentTime / video.duration > 0.25;
    }, null, { timeout: 45000 });
    const resume = await page.evaluate(() => {
      const video = document.querySelector('#art video');
      return { currentTime: video.currentTime, duration: video.duration,
        progress: video.currentTime / video.duration };
    });
    console.log('PASS episode progress resume after switching away and back:', JSON.stringify(resume));

    assert.deepEqual(pageErrors, [], 'Uncaught browser JavaScript errors: ' + pageErrors.join(' | '));
    console.log('PASS no uncaught page errors');
    console.log('BROWSER WATCH PAGE TEST PASSED');
  } catch (error) {
    console.error('BROWSER WATCH PAGE TEST FAILED:', error.stack || error);
    console.error('Browser diagnostics:', JSON.stringify({
      pageErrors,
      consoleErrors: consoleErrors.slice(-30),
      failedRequests: failedRequests.slice(-30),
      scriptResponses: scriptResponses.slice(-30),
      status: await page.locator('#stream-status').textContent().catch(() => ''),
      title: await page.locator('#ttl').textContent().catch(() => '')
    }, null, 2));
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
