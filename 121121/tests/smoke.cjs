'use strict';
// Opens the built site in a real Chrome and checks that the important screens appear.
// No extra packages: Chrome is already on GitHub's machines and on most computers.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict'), { execFile } = require('node:child_process');
const { createServer } = require('../tools/serve.cjs');
const places = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
const chrome = places.filter(p => p && fs.existsSync(p))[0];
if (!chrome) { console.error('Chrome was not found; set CHROME_PATH.'); process.exit(1); }
function screen(url) { // Everything except this computer is unreachable, as on a phone with no signal.
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-smoke-'));
  return new Promise((resolve, reject) => execFile(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-sandbox', '--lang=en-US', '--user-data-dir=' + profile, '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', '--window-size=375,800', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-default-browser-check', '--virtual-time-budget=3000', '--dump-dom', url], { maxBuffer: 64 * 1024 * 1024, timeout: 45000 }, (error, out) => { fs.rm(profile, { recursive: true, force: true, maxRetries: 5 }, () => (error && !out ? reject(error) : resolve(out))); }));
}
const count = (html, re) => (html.match(re) || []).length;
(async () => {
  const server = createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port + '/';
  try {
    const [plain, home, food, shelter, meals] = await Promise.all([fetch(base + 'plain-zh.html').then(r => r.text())].concat(['', '#c/foodbank', '#c/shelter', '#c/meals'].map(p => screen(base + p))));
    assert.match(home, /data-ready="true"/, 'the app must start'); assert.equal(count(home, /class="cat"/g), 8, 'eight categories');
    for (const m of home.matchAll(/data-count="([a-z]+)">(\d+)</g)) assert(Number(m[2]) > 0, 'category ' + m[1] + ' is empty');
    assert.equal(count(food, /<li class="resource"/g), 25, 'Food Bank shows its first 25 places');
    assert(count(shelter, /<li class="resource"/g) >= 8, 'shelter list'); assert(count(meals, /<li class="resource"/g) >= 6, 'meals list');
    for (const [name, html] of [['shelter', shelter], ['meals', meals], ['food', food]]) assert(!/undefined|NaN|\[object/.test(html.replace(/<script[\s\S]*?<\/script>/g, '')), name + ' shows a broken value');
    assert(count(plain, /href="tel:/g) > 100, 'text-only page lists phone numbers');
    console.log('PASS the site opens and shows every section');
  } finally { server.close(); }
})().catch(e => { console.error('FAIL ' + e.message); process.exit(1); });
