'use strict';
// Drives the built site in Chrome with a fixed copy of the directory and a fixed date, four tests at a time.
// Needs Playwright (NODE_PATH may point to it). Never attaches to a user's own browser.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
let pw; try { pw = require('playwright'); } catch (_) { pw = require(path.resolve(path.dirname(process.execPath), '../node_modules/playwright')); }
const { createServer } = require('../tools/serve.cjs');
const root = path.resolve(__dirname, '..'), output = path.join(root, 'qa'); fs.mkdirSync(output, { recursive: true });
const frozen = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/directory.json'), 'utf8')), NOON = '2026-12-24T12:30:00-08:00';
const count = type => frozen.data.resources.concat(frozen.foodbank.places).filter(r => r.type === type && (!r.active || (r.active[1] >= '2026-12-24' && r.active[0] <= '2027-01-14'))).length;
function encode(points) {
  let out = '', pl = 0, pn = 0;
  const num = v => { let s = v < 0 ? ~(v << 1) : v << 1; while (s >= 32) { out += String.fromCharCode((32 | (s & 31)) + 63); s >>= 5; } out += String.fromCharCode(s + 63); };
  points.forEach(([a, b]) => { const la = Math.round(a * 1e6), ln = Math.round(b * 1e6); num(la - pl); num(ln - pn); pl = la; pn = ln; });
  return out;
}
const ROUTE = { trip: { summary: { length: 0.3, time: 386 }, units: 'miles', legs: [{ shape: encode([[37.7853, -122.4117], [37.7818, -122.4126]]), maneuvers: [
  { type: 1, length: 0.1, time: 120, begin_shape_index: 0, end_shape_index: 1 },
  { type: 10, length: 0.2, time: 266, begin_shape_index: 1, end_shape_index: 1, street_names: ['Ellis Street'] },
  { type: 4, length: 0, time: 0, begin_shape_index: 1, end_shape_index: 1 }] }] } };
const FOOD = { generated_at: '2026-12-24T10:00:00.000Z', sites: Array.from({ length: 45 }, (_, i) => ({ id: 9000 + i, type: i ? 'ngn' : 'efb', county: 'sf', name: 'Live Pantry ' + i, address: (100 + i) + ' Test St', city: 'San Francisco', zip: '94103', lat: 37.77, lng: -122.41, phone: null, status: 'enrolling', distro_day: 'MON', distro_start: '10:00', distro_end: '11:00', distro_next: ['2030-01-07'], service_zips: ['94103'] })) };

(async () => {
  const server = createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port, errors = [], tests = [], results = [];
  const browser = await pw.chromium.launch({ channel: 'chrome', headless: true });
  const it = (name, fn) => tests.push([name, fn]);
  async function phone(opts) {
    const o = Object.assign({}, opts), routing = o.routing !== false, now = o.now || NOON; delete o.routing; delete o.now;
    const ctx = await browser.newContext(Object.assign({ locale: 'en-US', viewport: { width: 375, height: 700 }, serviceWorkers: 'block', geolocation: { latitude: 37.7853, longitude: -122.4117, accuracy: 15 }, permissions: ['geolocation'] }, o));
    const page = await ctx.newPage(); page.on('pageerror', e => errors.push(e.message)); await page.clock.setFixedTime(new Date(now));
    const payload = JSON.stringify({ checked: frozen.data.checked, routing, resources: frozen.data.resources, foodbank: frozen.foodbank }).replace(/</g, '\\u003c');
    await page.route(u => u.origin === base && u.pathname === '/', async r => { const res = await r.fetch(); r.fulfill({ response: res, body: (await res.text()).replace(/(<script id="resource-data" type="application\/json">)[\s\S]*?(<\/script>)/, (_, a, b) => a + payload + b) }); });
    await page.route('https://tile.openstreetmap.org/**', r => r.abort()); await page.route('https://foodlocator.sfmfoodbank.org/**', r => r.abort());
    await page.route('https://valhalla1.openstreetmap.de/**', r => r.fulfill({ json: ROUTE, headers: { 'access-control-allow-origin': '*' } }));
    return { ctx, page };
  }
  const open = async (page, hash) => { await page.goto(base + '/' + (hash || '')); await page.waitForSelector(hash ? '.resource' : 'body[data-ready]'); };

  it('Home loads with no third-party requests, no map library, and shows the weather notice', async () => {
    const { ctx, page } = await phone(), seen = []; page.on('request', r => seen.push(r.url())); await open(page);
    assert.equal(await page.locator('.cat').count(), 8); assert(!seen.some(u => u.startsWith('https:') || u.includes('leaflet')), seen.join());
    await page.screenshot({ path: path.join(output, 'mobile-home.png') });
    await page.locator('#weather-banner').click(); await page.waitForSelector('.badge-weather'); assert.match(await page.locator('#tip').innerText(), /walk in, no waitlist/); await page.screenshot({ path: path.join(output, 'mobile-weather.png') }); await ctx.close();
    const later = await phone({ now: '2026-12-30T12:30:00-08:00' }); await open(later.page); assert(!(await later.page.locator('#weather-banner').isVisible())); await later.ctx.close();
  });
  it('A place that will close says when; once closed it is last and not "open now"', async () => {
    const { ctx, page } = await phone(); await open(page, '#c/meals'); assert.match(await page.locator('#r-martin-meals').innerText(), /Closed Dec 25–Jan 11/); assert.match(await page.locator('#r-martin-meals').innerText(), /Open now/); await ctx.close();
    const shut = await phone({ now: '2026-12-28T12:30:00-08:00' }); await open(shut.page, '#c/meals'); assert.equal(await shut.page.locator('.resource').last().getAttribute('data-id'), 'martin-meals'); assert.match(await shut.page.locator('#r-martin-meals').innerText(), /Closed through Mon, Jan 11/);
    await shut.page.locator('[data-chip=open]').click(); assert.equal(await shut.page.locator('#r-martin-meals').count(), 0); assert.equal(await shut.page.locator('#r-glide').count(), 1); await shut.ctx.close();
    const xmas = await phone({ now: '2026-12-25T10:00:00-08:00' }); await open(xmas.page, '#c/health'); assert.match(await xmas.page.locator('#r-maria-x').innerText(), /Holiday today/); await xmas.ctx.close();
  });
  it('Food Bank lists every saved site, emergency first, 25 at a time', async () => {
    const { ctx, page } = await phone(); await open(page, '#c/foodbank');
    assert.equal(await page.locator('.resource').count(), 25); assert.match(await page.locator('.resource').first().innerText(), /Emergency food/);
    const total = Number((await page.locator('#count').innerText()).match(/\d+/)[0]); assert.equal(total, count('foodbank'));
    while (await page.locator('#more').isVisible()) await page.locator('#more').click();
    assert.equal(await page.locator('.resource').count(), total); await page.screenshot({ path: path.join(output, 'mobile-foodbank.png') }); await ctx.close();
  });
  it('Live Food Bank data replaces the saved copy; failure keeps it', async () => {
    const { ctx, page } = await phone(); await page.unroute('https://foodlocator.sfmfoodbank.org/**');
    await page.route('https://foodlocator.sfmfoodbank.org/**', r => r.fulfill({ json: FOOD, headers: { 'access-control-allow-origin': '*' } }));
    await open(page, '#c/foodbank'); await page.waitForFunction(() => /Live from/.test(document.getElementById('data-line').textContent)); assert.match(await page.locator('#list').innerText(), /Live Pantry 0/); await ctx.close();
    const second = await phone(); await open(second.page, '#c/foodbank'); await second.page.waitForTimeout(400); assert.match(await second.page.locator('#data-line').innerText(), /Saved copy/); await second.ctx.close();
  });
  it('Filters, ZIP search and three languages work', async () => {
    const { ctx, page } = await phone(); await open(page, '#c/foodbank');
    await page.locator('[data-chip=emergency]').click(); assert.equal(await page.locator('.resource').count(), frozen.foodbank.places.filter(p => p.kind === 'efb').length); await page.locator('[data-chip=emergency]').click();
    await page.locator('#search').fill('94124'); await page.waitForFunction(() => document.querySelectorAll('.resource').length < 25);
    await page.locator('#search').fill('zzzz-not-a-place'); await page.waitForSelector('#empty:visible'); await page.locator('#reset').click(); await page.waitForFunction(() => document.querySelectorAll('.resource').length === 25);
    await page.locator('#language').selectOption('zh'); assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN'); assert.match(await page.locator('#cat-title').innerText(), /食物银行/);
    await page.locator('#language').selectOption('es'); assert.match(await page.locator('#cat-title').innerText(), /Banco de alimentos/); await ctx.close();
  });
  it('Shelter: weather sites first, past winter sites gone, private shelters have no map', async () => {
    const { ctx, page } = await phone(); await open(page, '#c/shelter');
    assert.equal(await page.locator('.resource').count(), count('shelter')); assert.match(await page.locator('.resource').first().innerText(), /Weather shelter/); assert.equal(await page.locator('#r-winter-1').count(), 0); assert.equal(await page.locator('#r-winter-2').count(), 1);
    assert.equal(await page.locator('#r-la-casa [data-go], #r-la-casa [data-map]').count(), 0); assert.match(await page.locator('#r-la-casa').innerText(), /877-503-1850/); await ctx.close();
  });
  it('Location sorts by distance; denial keeps the list usable', async () => {
    const { ctx, page } = await phone({ permissions: [] }); await open(page, '#c/meals');
    await page.evaluate(() => { navigator.geolocation.getCurrentPosition = (_, fail) => setTimeout(() => fail({ code: 1 }), 10); });
    await page.locator('#locate').click(); await page.waitForFunction(() => /not shared/.test(document.getElementById('location-status').textContent)); assert.equal(await page.locator('.resource').count(), count('meals')); await ctx.close();
    const good = await phone(); await open(good.page, '#c/meals'); await good.page.locator('#locate').click(); await good.page.waitForSelector('.distance'); assert.equal(await good.page.locator('.resource').first().getAttribute('data-id'), 'glide'); await good.ctx.close();
  });
  it('Map shows a tapped place; failed tiles leave call and directions working', async () => {
    const { ctx, page } = await phone(); await open(page, '#c/foodbank'); await page.locator('[data-map]').first().click(); await page.waitForSelector('.leaflet-container');
    await page.waitForFunction(() => document.getElementById('pin-card').textContent.length > 10); assert.match(await page.locator('#pin-card').innerText(), /415|211/); assert(await page.locator('#pin-card [data-go]').isVisible());
    await page.waitForFunction(() => /map images/.test(document.getElementById('map-status').textContent)); await page.screenshot({ path: path.join(output, 'mobile-map.png') });
    await page.goBack(); await page.waitForFunction(() => document.body.dataset.screen === 'list'); await ctx.close();
  });
  it('Go here offers site navigation or Google Maps with the right link', async () => {
    const { ctx, page } = await phone(); await open(page, '#c/meals'); await page.locator('#r-st-anthony [data-go]').click(); await page.waitForSelector('#go-sheet:visible');
    const g = new URL(await page.locator('#go-google').getAttribute('href')); assert.equal(g.hostname, 'www.google.com'); assert.equal(g.searchParams.get('destination'), '121 Golden Gate Ave, San Francisco, CA 94102'); assert.equal(g.searchParams.get('dir_action'), 'navigate');
    await page.screenshot({ path: path.join(output, 'mobile-go.png') }); await page.locator('#go-close').click(); await page.waitForSelector('#go-sheet', { state: 'hidden' }); await ctx.close();
  });
  it('Without a contact email only Google Maps is offered and routing is never called', async () => {
    const { ctx, page } = await phone({ routing: false }), calls = []; page.on('request', r => { if (r.url().includes('valhalla')) calls.push(r.url()); });
    await open(page, '#c/meals'); await page.locator('#r-st-anthony [data-go]').click(); await page.waitForSelector('#go-sheet:visible');
    assert(!(await page.locator('#go-inapp').isVisible())); assert(await page.locator('#go-google').isVisible());
    await page.goto(base + '/#c/meals/nav/st-anthony'); await page.waitForFunction(() => document.body.dataset.screen === 'list'); assert.deepEqual(calls, []); await ctx.close();
  });
  it('Site navigation draws a route, gives steps, and ends cleanly', async () => {
    const { ctx, page } = await phone(); await open(page, '#c/meals'); await page.locator('#r-st-anthony [data-go]').click(); await page.locator('#go-inapp').click();
    await page.waitForFunction(() => document.querySelectorAll('#step-list li').length === 3, null, { timeout: 15000 }); assert.match(await page.locator('#step-list').innerText(), /Turn right onto Ellis Street/); assert.match(await page.locator('#nav-sub').innerText(), /mi left/);
    assert.notEqual(await page.locator('#nav-instruction').innerText(), 'You have arrived'); await page.screenshot({ path: path.join(output, 'mobile-nav.png') });
    await page.locator('#nav-end').click(); await page.waitForFunction(() => document.body.dataset.screen === 'list'); assert(await page.locator('#list').isVisible()); await ctx.close();
  });
  it('Far from the route never reports arrival', async () => {
    const { ctx, page } = await phone({ geolocation: { latitude: 37.7400, longitude: -122.4700, accuracy: 15 } }); await open(page, '#c/meals'); await page.locator('#r-st-anthony [data-go]').click(); await page.locator('#go-inapp').click();
    await page.waitForFunction(() => document.querySelectorAll('#step-list li').length === 3, null, { timeout: 15000 }); await page.waitForTimeout(1500); assert.notEqual(await page.locator('#nav-instruction').innerText(), 'You have arrived'); await ctx.close();
  });
  it('If the route service fails, the user still gets Google Maps and retry', async () => {
    const { ctx, page } = await phone(); await page.unroute('https://valhalla1.openstreetmap.de/**'); await page.route('https://valhalla1.openstreetmap.de/**', r => r.abort());
    await open(page, '#c/meals'); await page.locator('#r-st-anthony [data-go]').click(); await page.locator('#go-inapp').click(); await page.waitForFunction(() => !document.getElementById('nav-retry').hidden, null, { timeout: 15000 });
    assert.match(await page.locator('#nav-google').getAttribute('href'), /google\.com\/maps\/dir/); await ctx.close();
  });
  it('Without GPS the user can tap the map to set a start point', async () => {
    const { ctx, page } = await phone({ permissions: [] }); await open(page, '#c/meals'); await page.evaluate(() => { navigator.geolocation.getCurrentPosition = (_, fail) => setTimeout(() => fail({ code: 2 }), 10); });
    await page.locator('#r-st-anthony [data-go]').click(); await page.locator('#go-inapp').click(); await page.waitForFunction(() => /could not get your location/.test(document.getElementById('nav-instruction').textContent), null, { timeout: 15000 });
    await page.locator('#map').click({ position: { x: 150, y: 120 } }); await page.waitForFunction(() => document.querySelectorAll('#step-list li').length === 3, null, { timeout: 15000 }); await ctx.close();
  });
  it('Save list downloads the current category', async () => {
    const { ctx, page } = await phone(); await open(page, '#c/meals'); const promise = page.waitForEvent('download'); await page.locator('#save-list').click(); const text = fs.readFileSync(await (await promise).path(), 'utf8');
    assert(text.includes('GLIDE') && text.includes('415-674-6000') && text.includes('Closed Dec 25–Jan 11')); await ctx.close();
  });
  it('320 and 375 px: no sideways scrolling on any screen, tap targets stay large', async () => {
    await Promise.all([320, 375].map(async width => {
      const { ctx, page } = await phone({ viewport: { width, height: 640 } });
      for (const hash of ['', '#c/foodbank', '#c/shelter', '#c/meals', '#c/phone']) {
        await open(page, hash); assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), hash + ' at ' + width);
        assert.equal(await page.evaluate(() => [...document.querySelectorAll('.actions .button,.cat,.chip,.toggle,.weather')].filter(e => e.offsetParent && e.getBoundingClientRect().height < 40).length), 0, 'tap targets at ' + width + hash);
      }
      await page.screenshot({ path: path.join(output, 'mobile-' + width + '.png') }); await ctx.close();
    }));
  });
  it('Blocked storage still works; a map script failure keeps the list', async () => {
    const { ctx, page } = await phone(); await page.addInitScript(() => { Storage.prototype.getItem = () => { throw new Error('blocked'); }; Storage.prototype.setItem = () => { throw new Error('blocked'); }; });
    await page.route('**/vendor/leaflet/**', r => r.abort()); await open(page, '#c/meals'); await page.locator('#view-map').click(); await page.waitForFunction(() => /could not load/.test(document.getElementById('map-status').textContent)); await ctx.close();
  });
  it('Without JavaScript every category links to the text directory', async () => {
    const ctx = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 375, height: 700 } }), p = await ctx.newPage(); await p.goto(base); await p.locator('.cat').first().click(); await p.waitForURL('**/plain.html#foodbank'); assert((await p.locator('a[href^="tel:"]').count()) > 100); await ctx.close();
  });
  it('After one visit the directory reopens with no connection', async () => {
    const ctx = await browser.newContext({ locale: 'en-US', viewport: { width: 375, height: 700 } }), p = await ctx.newPage(); await p.route('https://foodlocator.sfmfoodbank.org/**', r => r.abort());
    await p.goto(base); await p.evaluate(() => navigator.serviceWorker.ready); await p.waitForFunction(() => !!navigator.serviceWorker.controller); await ctx.setOffline(true); await p.reload(); await p.waitForSelector('body[data-ready]'); assert(await p.locator('#offline-notice').isVisible());
    await p.locator('.cat').first().click(); await p.waitForSelector('.resource'); assert.equal(await p.locator('.resource').count(), 25); await p.locator('#view-map').click(); await p.waitForFunction(() => /connection/.test(document.getElementById('map-status').textContent)); await ctx.close();
  });
  it('Desktop shows the list and map together', async () => {
    const { ctx, page } = await phone({ viewport: { width: 1280, height: 900 } }); await page.goto(base + '/#c/shelter'); await page.waitForSelector('.leaflet-container'); assert(await page.locator('#list').isVisible()); assert(await page.locator('#map').isVisible()); await page.screenshot({ path: path.join(output, 'desktop.png') }); await ctx.close();
  });

  const queue = tests.slice();
  await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) { const [name, fn] = queue.shift(); try { await fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name, e.message.split('\n').slice(0, 6).join('\n  ')]); } } }));
  await browser.close(); server.close();
  if (errors.length) results.push(['FAIL', 'No uncaught browser errors', errors.join('\n')]); else results.push(['PASS', 'No uncaught browser errors']);
  results.forEach(r => console.log(r[0] + ' ' + r[1] + (r[2] ? '\n  ' + r[2] : '')));
  const failed = results.filter(r => r[0] === 'FAIL');
  if (failed.length) { console.log(failed.length + ' failed'); process.exitCode = 1; } else { console.log('All ' + results.length + ' passed'); fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify({ checked: new Date().toISOString().slice(0, 10), checks: results.map(r => r[1]).sort() }, null, 2) + '\n'); }
})().catch(e => { console.error(e); process.exitCode = 1; });
