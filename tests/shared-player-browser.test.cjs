const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const html = path.join(root, 'Dawn-Watch-v03-artplayer.html');
const mime = {'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript'};
(async () => {
  const server = http.createServer((req,res) => {
    const pathname = decodeURIComponent((req.url || '/').split('?')[0]);
    const target = path.resolve(root, '.' + pathname);
    if (!target.startsWith(root)) { res.writeHead(403).end(); return; }
    fs.readFile(target, (err, data) => {
      if (err) { res.writeHead(404).end(); return; }
      res.writeHead(200, {'content-type':mime[path.extname(target)] || 'application/octet-stream'});
      res.end(data);
    });
  });
  await new Promise(resolve => server.listen(4173, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({headless:true,args:['--autoplay-policy=no-user-gesture-required']});
    const page = await browser.newPage();
    page.setDefaultTimeout(60000);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto('http://127.0.0.1:4173/Dawn-Watch-v03-artplayer.html', {waitUntil:'domcontentloaded'});
    await page.waitForFunction(() => {
      const el = document.querySelector('#art');
      return !!el && el.querySelector('.art-video-player video');
    }, null, {timeout:60000});
    await page.waitForFunction(() => window.YozoraPlayback && window.YozoraTsukiroPlayer, null, {timeout:60000});
    await page.waitForFunction(() => {
      const video = document.querySelector('#art video');
      return !!video && video.readyState >= 1 && Number.isFinite(video.duration) && video.duration > 0;
    }, null, {timeout:60000});
    const result = await page.evaluate(async () => {
      const video = document.querySelector('#art video');
      await video.play();
      await new Promise(resolve => setTimeout(resolve, 2500));
      return {
        playerMounted: !!document.querySelector('#art .art-video-player'),
        duration: video.duration,
        readyState: video.readyState,
        currentTime: video.currentTime,
        paused: video.paused,
        sharedAdapter: typeof window.YozoraTsukiroPlayer === 'function',
        captionsState: window.art && window.art.captionState ? {
          on: window.art.captionState.on,
          size: window.art.captionState.size,
          color: window.art.captionState.color,
          bg: window.art.captionState.bg
        } : null,
        captionsControlMounted: !!(window.art && window.art.captionButton),
        captionStyleMounted: !!document.getElementById('yozora-tsukiro-caption-style')
      };
    });
    if (!result.playerMounted || !result.sharedAdapter || result.paused || result.currentTime <= 0) {
      throw new Error('Playback smoke test did not reach active playback: ' + JSON.stringify(result));
    }
    if (!result.captionsState || !result.captionsControlMounted || !result.captionStyleMounted) {
      throw new Error('Shared caption controls did not mount: ' + JSON.stringify(result));
    }
    const captionToggle = await page.evaluate(() => {
      const before = window.art.captionState.on;
      window.art.captionButton.click();
      return {before, after:window.art.captionState.on};
    });
    if (captionToggle.before === captionToggle.after) {
      throw new Error('Caption toggle did not change state: ' + JSON.stringify(captionToggle));
    }
    if (pageErrors.length) throw new Error('Browser page errors: ' + pageErrors.join(' | '));
    console.log('PASS shared Yozora player mounted and advanced media:', JSON.stringify(result));
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exit(1); });
