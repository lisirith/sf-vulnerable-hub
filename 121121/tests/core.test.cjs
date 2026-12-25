'use strict';
// How the site's code behaves. Uses a fixed copy of the directory (24 December 2026), so ordinary
// updates to the real data never break these tests. tests/data.test.cjs checks the real data.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const C = require('../js/core.js'), frozen = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/directory.json'), 'utf8'));
const data = frozen.data, pantries = frozen.foodbank.places, all = data.resources.concat(pantries), by = id => all.find(r => r.id === id);
const at = (date, time) => C.sfNow(new Date(date + 'T' + time + ':00' + (date.slice(5) > '03-14' && date.slice(5) < '11-01' ? '-07:00' : '-08:00')));

test('Interface translations have matching keys', () => {
  for (const lang of ['es', 'zh']) assert.deepEqual(Object.keys(C.labels[lang]).sort(), Object.keys(C.labels.en).sort());
});
test('Food Bank export is normalized safely', () => {
  const list = C.pantriesFromExport({ sites: [
    { id: 1, type: 'ngn', county: 'sf', name: 'A', address: '1 Main St', city: 'San Francisco', zip: '94102', lat: 37.78, lng: -122.41, phone: '(415) 555-0100', status: 'waitlist', distro_day: 'MON', distro_start: '10:00', distro_end: '11:00', distro_next: [], service_zips: ['94102'] },
    { id: 2, type: 'ngn', county: 'marin', name: 'B', address: '1 Elm', city: 'Novato', zip: '94949', status: 'open' },
    { id: 3, type: 'efb', county: 'sf', name: 'C', address: '2 Main St', city: 'San Francisco', zip: '94103', lat: 0, lng: 0, phone: null, status: 'open' },
    { id: 4, type: 'ngn', county: 'sf', name: 'D', address: '3 Main St', city: 'San Francisco', zip: '94103', status: 'closed' }
  ] });
  assert.equal(list.length, 2);
  assert.equal(list[0].phone, '4155550100');
  assert.equal(list[1].phone, C.FOOD_HOTLINE);
  assert.equal(list[1].lat, null);
  assert.throws(() => C.pantriesFromExport({ nope: true }));
});
test('Search covers name, street, ZIP and any language', () => {
  assert.equal(C.filter(all, { category: 'meals', query: "St. Anthony's" }, null)[0].id, 'st-anthony');
  assert(C.filter(all, { category: 'foodbank', query: '94103' }, null).length > 1);
  assert.equal(C.filter(all, { query: 'bayview jennings', category: 'meals' }, null)[0].id, 'mother-brown');
  assert.equal(C.filter(all, { category: 'meals', query: '<script>' }, null).length, 0);
  assert(C.filter(all, { query: '免费餐食' }, null).length >= 8);
});
test('Food Bank ordering puts emergency food first and waitlists last', () => {
  const list = C.filter(all, { category: 'foodbank' }, null);
  assert.equal(list[0].access, 'emergency');
  assert(['referral', 'pantryWait'].includes(list[list.length - 1].access));
  assert(C.filter(all, { category: 'foodbank', chips: { enrolling: true } }, null).every(r => r.access !== 'pantryWait'));
});
test('Nearest sorts by distance within the same access level', () => {
  assert.equal(C.filter(all, { category: 'meals', here: by('glide') }, null).filter(r => r.access === 'allwelcome')[0].id, 'glide');
});
test('Published hours use San Francisco time and handle overnight windows', () => {
  assert.equal(C.openState(by('glide'), at('2026-11-09', '08:00')).s, 'open');
  assert.equal(C.openState(by('glide'), at('2026-11-09', '10:00')).s, 'later');
  assert.equal(C.openState(by('glide'), at('2026-11-09', '18:00')).s, 'closed');
  assert.equal(C.openState(by('dolores'), at('2026-11-09', '23:00')).s, 'open');
  assert.equal(C.openState(by('dolores'), at('2026-11-10', '06:30')).s, 'open');
  assert.equal(C.openState(by('dolores'), at('2026-11-10', '12:00')).s, 'later');
  assert.equal(C.openState(by('pit-eddy-jones'), at('2026-11-09', '03:00')).all, true);
  assert.equal(C.sfNow(new Date('2026-11-09T02:00:00Z')).day, 0, 'UTC Monday 02:00 is still Sunday in SF');
  assert.match(C.hoursText(by('bayview-dropin'), 'en'), /8 am–midnight/); assert.match(C.hoursText(by('bayview-dropin'), 'zh'), /8:00–24:00/);
});
test('Winter shelter shows only near its own dates', () => {
  const w = by('winter-1'), w2 = by('winter-2');
  assert(C.isActive(w, '2026-11-08')); assert(C.isActive(w, '2026-12-13')); assert(!C.isActive(w, '2026-12-14'));
  assert(!C.isActive(w2, '2026-11-08')); assert(C.isActive(w2, '2026-12-14'));
  assert.equal(C.statusLine(w, 'en', at('2026-11-08', '12:00')).cls, 'later');
});
test('An official closing is announced, takes effect, and ends by itself', () => {
  const m = by('martin-meals');
  assert.equal(C.openState(m, at('2026-12-24', '12:30')).s, 'open'); assert.equal(C.noticeText(m, 'en', at('2026-12-24', '12:30')), 'Closed Dec 25–Jan 11'); assert.match(C.noticeText(m, 'zh', at('2026-12-24', '12:30')), /^12月25日–1月11日关闭$/);
  const shut = at('2026-12-28', '12:30');
  assert.equal(C.openState(m, shut).s, 'closed'); assert.match(C.statusLine(m, 'en', shut).text, /^Closed through Mon, Jan 11$/); assert.equal(C.noticeText(m, 'en', shut), '', 'not said twice');
  const list = C.filter(all, { category: 'meals' }, shut); assert.equal(list[list.length - 1].id, 'martin-meals'); assert(!C.filter(all, { category: 'meals', chips: { open: true } }, shut).includes(m));
  const back = at('2027-01-12', '12:30'); assert.equal(C.openState(m, back).s, 'open'); assert.equal(C.noticeText(m, 'en', back), '');
  const card = C.card(m, 'zh', { now: at('2026-12-24', '12:30'), checked: data.checked }); assert(card.includes('class="warn"') && card.includes('Martin&#39;s will be closed'));
});
test('Scattered closing days are all listed', () => {
  assert.equal(C.noticeText(by('ap-3rd-street'), 'en', at('2026-12-22', '10:00')), 'Closed Dec 23–Dec 28, Dec 31–Jan 1');
  assert.equal(C.openState(by('ap-3rd-street'), at('2026-12-29', '10:00')).s, 'open'); assert.equal(C.statusLine(by('ap-3rd-street'), 'en', at('2026-12-31', '10:00')).cls, 'closed');
});
test('Weather shelters come first and follow their day-by-day times', () => {
  const now = at('2026-12-24', '20:00'), list = C.filter(all, { category: 'shelter' }, now);
  assert.deepEqual(list.slice(0, 5).map(r => r.access), Array(5).fill('weather')); assert.equal(list[5].id, 'dolores');
  assert.equal(C.openState(by('weather-next-door'), now).all, true); assert.equal(C.openState(by('weather-sanctuary'), now).until, 1440);
  assert.equal(C.openState(by('weather-st-mary-s-cathedral'), at('2026-12-25', '06:30')).until, 420, 'still open from the night before');
  const mnrc = by('weather-mission-neighborhood-resource-center'); assert.equal(C.openState(mnrc, at('2026-12-25', '10:00')).s, 'closed'); assert.match(C.hoursText(mnrc, 'en', now), /^Dec 24: 6 am–12 pm; Dec 25: closed; Dec 26: 6 am–2 pm; Dec 27: closed; Dec 28: 7 am–5:30 pm$/);
  assert.equal(C.hoursText(by('weather-next-door'), 'zh', now), '12月24日–12月28日：24 小时开放');
  assert.equal(C.filter(all, { category: 'shelter' }, at('2026-12-29', '10:00')).filter(r => r.access === 'weather').length, 0);
});
test('City holidays are recognized, including observed days', () => {
  for (const d of ['2026-11-26', '2026-11-27', '2026-12-25', '2027-01-01', '2027-01-18', '2027-02-15', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-10-11', '2027-11-11']) assert(C.isHoliday(d), d);
  for (const d of ['2026-12-24', '2026-12-26', '2027-01-19', '2027-02-08', '2027-05-24', '2027-07-06', '2027-11-04']) assert(!C.isHoliday(d), d);
});
test('On a holiday nobody is told a place is open for certain', () => {
  const xmas = at('2026-12-25', '10:00');
  assert.equal(C.openState(by('maria-x'), xmas), null); assert.equal(C.statusLine(by('maria-x'), 'en', xmas).text, C.labels.en.holiday);
  assert.equal(C.openState(by('pit-un-plaza'), xmas).all, true); assert.equal(C.openState(by('awp-dropin'), xmas).all, true);
  const p = Object.assign({}, pantries.find(x => x.day === 'FRI' && x.start >= '09:00'), { start: '09:30', end: '11:30', next: ['2026-12-25'] }); assert.equal(C.openState(p, xmas).s, 'open', 'the Food Bank publishes its own dates');
});
test('Places we could not confirm say so', () => {
  const r = Object.assign({}, by('sobering-center'), { unconfirmed: '2026-12-24', checked: '2026-12-01' });
  for (const lang of ['en', 'es', 'zh']) assert(C.card(r, lang, { checked: '2026-12-24' }).includes(C.escape(C.labels[lang].unconfirmed)));
  assert(C.card(r, 'en', { checked: '2026-12-24' }).includes('Dec 1, 2026'), 'shows when it was last confirmed');
});
test('A place nobody could confirm for over a month asks visitors to call first', () => {
  const r = Object.assign({}, by('ap-swords'), { checked: '2026-12-01' }), show = (x, date, lang) => C.card(x, lang || 'en', { now: at(date, '10:00'), checked: date });
  assert(!show(r, '2026-12-31').includes('Last confirmed')); assert(show(r, '2027-01-01').includes('Last confirmed Dec 1, 2026. Call before you go.')); assert(show(r, '2027-01-01', 'zh').includes('上次核实是 2026年12月1日'));
  assert(!show(Object.assign({}, by('line-hsh'), { checked: '2026-12-01' }), '2027-02-01').includes('Last confirmed'), 'a help line is the call itself');
  const doubt = show(Object.assign({}, r, { unconfirmed: '2027-01-01' }), '2027-02-01'); assert(doubt.includes(C.escape(C.labels.en.unconfirmed)) && !doubt.includes('Last confirmed'), 'one warning is enough');
  assert(C.plainPage([r], 'en', '2027-02-01').includes('Last confirmed Dec 1, 2026')); assert(C.plainPage([r], 'en', '2026-12-20').includes('Checked Dec 1, 2026')); assert(!C.plainPage([r], 'en', '2026-12-01').includes('Checked Dec 1'));
});
test('Shared notes and place notes can be combined', () => {
  assert.match(C.placeNote(by('ap-larkin'), 'en'), /^Drop in 10 am–noon; by appointment 1–4 pm\. For ages 18–24/); assert.match(C.placeNote(by('pit-un-plaza'), 'zh'), /公共厕所/);
});
test('Pantries with bad source times do not claim to be open', () => {
  const p = Object.assign({}, pantries.find(x => x.kind === 'ngn'), { day: 'MON', start: '00:00', end: '01:00', next: ['2026-11-16'] });
  assert.equal(C.openState(p, at('2026-11-16', '00:30')), null); assert(C.hoursText(p, 'en').includes('not listed'));
});
test('Google Maps links use the address, start navigation and carry no user position', () => {
  const u = new URL(C.directions(by('glide')));
  assert.equal(u.hostname, 'www.google.com'); assert.equal(u.searchParams.get('travelmode'), 'walking'); assert.equal(u.searchParams.get('dir_action'), 'navigate'); assert.equal(u.searchParams.get('destination'), by('glide').address); assert(!u.searchParams.has('origin'));
  assert.match(new URL(C.directions(by('pit-turk-hyde'))).searchParams.get('destination'), /^37\.\d+,-122\.\d+$/);
  assert.equal(new URL(C.directions(by('pit-turk-hyde'), 'transit')).searchParams.get('travelmode'), 'transit');
});
test('Routing output becomes short street-level steps in each language', () => {
  const steps = C.buildSteps([
    { type: 3, length: 0.0197, time: 20, begin_shape_index: 0, end_shape_index: 2, begin_cardinal_direction: 'south' },
    { type: 10, length: 0.0559, time: 60, begin_shape_index: 2, end_shape_index: 4, street_names: ['Ellis Street'] },
    { type: 15, length: 0.1957, time: 200, begin_shape_index: 4, end_shape_index: 8, street_names: ['US 101 North', 'Jones Street'] },
    { type: 15, length: 0.005, time: 5, begin_shape_index: 8, end_shape_index: 9 },
    { type: 10, length: 0.01, time: 8, begin_shape_index: 9, end_shape_index: 10 },
    { type: 6, length: 0, time: 0, begin_shape_index: 10, end_shape_index: 10 }
  ]);
  assert.equal(steps.length, 4);
  assert.equal(C.stepText(steps[0], 'en'), 'Head south');
  assert.equal(C.stepText(steps[1], 'en'), 'Turn right onto Ellis Street');
  assert.equal(C.stepText(steps[2], 'zh'), '左转进入 Jones Street');
  assert.equal(C.stepText(steps[1], 'es'), 'Gire a la derecha en Ellis Street');
  assert.equal(C.stepText(steps[3], 'zh'), '目的地在左侧');
  assert.equal(steps[2].end, 10);
});
test('The first step gets a compass direction computed from the route', () => {
  const steps = C.buildSteps([{ type: 1, length: 0.09, time: 90, begin_shape_index: 0, end_shape_index: 1 }, { type: 4, length: 0, time: 0, begin_shape_index: 1, end_shape_index: 1 }], [[37.7853, -122.4117], [37.7840, -122.4117]]);
  assert.equal(C.stepText(steps[0], 'en'), 'Head south'); assert.equal(C.stepText(steps[0], 'zh'), '向南走');
});
test('Route shape decodes correctly', () => {
  assert.deepEqual(C.decodePolyline6('_izlhA~rlgdF'), [[38.5, -120.2]]);
});
test('Rendering escapes hostile text', () => {
  const bad = '<img src=x onerror=alert(1)>', html = C.card(Object.assign({}, by('glide'), { name: bad, en: { note: '<b>x</b>' }, notice: { text: bad, until: '2099-01-01' } }), 'en', { checked: data.checked });
  assert(!html.includes('<img') && !html.includes('<b>x'));
  assert(!C.plainPage([Object.assign({}, by('glide'), { notice: { text: bad, until: '2099-01-01' } })], 'en', data.checked).includes('<img'));
});
