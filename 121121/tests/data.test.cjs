'use strict';
// Rules the published data and pages must always meet. GitHub runs this after every automatic update,
// and nothing is published if one of them fails.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const C = require('../js/core.js'), root = path.resolve(__dirname, '..'), text = p => fs.readFileSync(path.join(root, p), 'utf8');
const data = JSON.parse(text('data/resources.json')), foodbank = JSON.parse(text('data/foodbank.json')), all = data.resources.concat(foodbank.places);
const DATE = /^20\d\d-\d\d-\d\d$/, TIME = /^([01]\d|2[0-4]):[0-5]\d$/;

test('Curated places carry sources, usable phones and translations', () => {
  const ids = new Set(); assert(data.resources.length >= 70, String(data.resources.length));
  for (const r of data.resources) {
    assert(!ids.has(r.id), r.id); ids.add(r.id); assert.match(r.id, /^[a-z0-9-]+$/);
    assert(C.CATEGORIES.includes(r.type), r.id); assert(r.name && r.name.length < 120, r.id);
    if (r.phone !== null) assert.match(r.phone, /^([2-9]\d{2}[2-9]\d{6}|\d{3})$/, r.id);
    assert(r.sources.length, r.id); r.sources.forEach(s => assert.equal(new URL(s.url).protocol, 'https:', r.id));
    if (r.url) assert.equal(new URL(r.url).protocol, 'https:', r.id);
    for (const lang of ['en', 'es', 'zh']) { assert(C.placeNote(r, lang), r.id + ' note ' + lang); assert(C.labels[lang]['b_' + r.access], r.id + ' badge'); }
  }
  for (const id of ['glide', 'st-anthony', 'dolores', 'next-door', 'line-911', 'line-988', 'line-311', 'line-211', 'line-shelter', 'line-foodbank']) assert(ids.has(id), id + ' must never disappear by itself');
});
test('Hours, dates and notices are well formed', () => {
  assert.match(data.checked, DATE); assert.match(data.updated, DATE); assert(data.checked <= C.addDays(new Date().toISOString().slice(0, 10), 1), 'a check cannot be in the future');
  for (const r of data.resources) {
    (r.hours || []).forEach(w => { assert.match(w[0], /^[0-6]{1,7}$/, r.id); assert.match(w[1], TIME, r.id); assert.match(w[2], TIME, r.id); if (w[3]) assert(C.labels.en['m_' + w[3]], r.id + ' ' + w[3]); });
    if (r.checked) assert.match(r.checked, DATE, r.id); if (r.active) { assert.match(r.active[0], DATE, r.id); assert(r.active[0] <= r.active[1], r.id); }
    if (r.dated) Object.entries(r.dated).forEach(([d, v]) => { assert.match(d, DATE, r.id); assert(v.length === 0 || (v.length === 2 && v.every(x => TIME.test(x))), r.id); });
    if (r.notice) { assert.match(r.notice.until, DATE, r.id); assert(r.notice.text, r.id); (r.notice.closed || []).forEach(s => assert(DATE.test(s[0]) && s[0] <= s[1], r.id)); }
    for (const lang of ['en', 'es', 'zh']) for (const time of ['T06:00:00-08:00', 'T12:30:00-08:00', 'T23:30:00-08:00']) { const html = C.card(r, lang, { now: C.sfNow(new Date(data.checked + time)), checked: data.checked }); assert(!/undefined|NaN|Invalid Date|\[object/.test(html), r.id + ' ' + lang); }
  }
});
test('Every place that can be navigated to is inside San Francisco', () => {
  for (const r of all.filter(C.hasPoint)) { assert(r.lat > 37.70 && r.lat < 37.85, r.id); assert(r.lng > -122.53 && r.lng < -122.35, r.id); }
  assert.deepEqual(data.resources.filter(r => r.type !== 'phone' && !r.confidential && r.address && !C.hasPoint(r)).map(r => r.id), []);
});
test('Confidential shelters never expose an address or a map pin', () => {
  const hidden = data.resources.filter(x => x.confidential); assert(hidden.length >= 4);
  for (const r of hidden) { assert.equal(r.address, ''); assert(!C.hasPoint(r), r.id); const html = C.card(r, 'en', { checked: data.checked }); assert(!html.includes('data-go=') && !html.includes('data-map='), r.id); assert(html.includes('private'), r.id); }
});
test('Food Bank list is complete, unique and has phones', () => {
  assert(foodbank.places.length >= 40, String(foodbank.places.length)); assert.equal(new Set(foodbank.places.map(p => p.id)).size, foodbank.places.length); assert.equal(new URL(foodbank.source).hostname, 'foodlocator.sfmfoodbank.org');
  foodbank.places.forEach(p => { assert.match(p.phone, /^\d{10}$/, p.id); assert(C.hasPoint(p), p.id); assert.equal(p.type, 'foodbank'); });
});
test('Pages were built from this data', () => {
  const html = text('index.html'), page = JSON.parse(html.match(/<script id="resource-data" type="application\/json">([\s\S]*?)<\/script>/)[1]);
  assert.equal(page.checked, data.checked); assert.deepEqual(page.resources.map(r => r.id), data.resources.map(r => r.id)); assert.equal(page.foodbank.generated, foodbank.generated);
  page.resources.forEach((r, i) => { assert.equal(r.phone, data.resources[i].phone, r.id); assert.deepEqual(r.hours, data.resources[i].hours, r.id); });
  assert(!/<script[^>]+src="https?:/.test(html)); assert(!/<link[^>]+href="https?:/.test(html)); assert(!html.includes('leaflet.js'), 'map library must load on demand'); assert(html.includes('href="plain.html#foodbank"'), 'category links must work without JavaScript');
  for (const f of ['index.html', 'plain.html', 'sw.js', 'sitemap.xml', 'robots.txt']) assert.equal(text(f), text('dist/' + f), f + ' differs from dist/');
});
test('Text-only pages list every phone number', () => {
  for (const name of ['plain.html', 'plain-es.html', 'plain-zh.html']) {
    const html = text(name); for (const r of data.resources.filter(x => x.phone && C.isActive(x, data.checked))) assert(html.includes(C.telHref(r.phone, r.ext)), name + ' ' + r.id);
    assert(!/1269 Howard/.test(html), 'private shelter office addresses must not appear'); assert(!/undefined|NaN|Invalid Date/.test(html), name);
  }
});
test('Search engines get a map of the site with the date of the last change', () => {
  const map = text('sitemap.xml'); assert.equal((map.match(/<loc>/g) || []).length, 4); assert(map.includes('<lastmod>' + data.updated + '</lastmod>')); assert.match(text('robots.txt'), /Sitemap: https:\/\/sf-vulnerable-hub\.vercel\.app\/sitemap\.xml/);
});
test('Offline cache excludes map tiles and third-party data', () => {
  const sw = text('sw.js'); assert(sw.includes('if(!CORE.has(url))return')); assert(!sw.includes('tile.openstreetmap.org'));
});
