'use strict';
// Waits until the public website serves the version that was just built. Fails after five minutes,
// so a deployment that never happened does not go unnoticed.
const fs = require('node:fs'), path = require('node:path');
const SITE = process.env.SITE_URL || 'https://sf-vulnerable-hub.vercel.app/';
const want = fs.readFileSync(path.resolve(__dirname, '../sw.js'), 'utf8').match(/sf-neighbor-[0-9a-f]{12}/)[0];
const wait = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const end = Date.now() + Number(process.env.WAIT_MS || 300000); let seen = '';
  while (Date.now() < end) {
    try {
      const text = await (await fetch(SITE + 'sw.js?check=' + Date.now(), { cache: 'no-store', signal: AbortSignal.timeout(15000) })).text();
      seen = (text.match(/sf-neighbor-[0-9a-f]{12}/) || ['（读不到版本号）'])[0];
      if (seen === want) { console.log('网站已更新到 ' + want); return; }
    } catch (e) { seen = e.message; }
    await wait(10000);
  }
  console.error('网站还没有更新：应为 ' + want + '，现在是 ' + seen + '。请到 Vercel 查看部署记录。'); process.exitCode = 1;
})();
