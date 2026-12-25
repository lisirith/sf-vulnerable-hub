'use strict';
// Exercises the daily check offline. The samples keep the wording and layout the official pages had on
// 24 December 2026; each test changes one thing and looks at what the tool decides.
const test = require('node:test'), assert = require('node:assert/strict');
const T = require('../tools/lib/text.cjs'), S = require('../tools/lib/sources.cjs'), R = require('../tools/lib/report.cjs'), { run, tidyHours, sameHours, validHours, validPhone } = require('../tools/lib/check.cjs'), Issue = require('../tools/report-issue.cjs'), Home = require('../tools/home-check.cjs');
const { fixture, body, rawFood } = require('./helpers.cjs');
const PAGES = fixture('official-pages.json'), DIR = fixture('directory.json');
const U = Object.assign({}, S.URLS), url = id => DIR.data.resources.find(r => r.id === id).sources[0].url;

/* Runs the check. `edit` may change the pages, `status` maps a URL to an HTTP failure. */
async function check(options) {
  const o = Object.assign({ today: DIR.today, status: {} }, options), pages = structuredClone(PAGES), start = structuredClone(DIR), hits = [];
  start.food = rawFood(start.foodbank.places, start.foodbank.generated);
  if (o.edit) o.edit(pages, start);
  const fetch = async u => {
    hits.push(u); const s = o.status[u];
    if (s === 'timeout') { const e = new Error('slow'); e.name = 'TimeoutError'; throw e; }
    const text = u === start.foodbank.source ? start.food : pages[u] && body(pages[u]);
    return { status: s || (text ? 200 : 403), ok: !s && !!text, text: async () => (s ? 'error' : text || 'blocked') };
  };
  const result = await run({ data: start.data, foodbank: start.foodbank, state: start.state, today: o.today, force: o.force, reader: S.makeReader({ fetch, pause: 0, retryWait: 0 }), geocode: o.geocode || (async () => null), crossing: o.crossing || (async () => null) });
  result.place = id => result.data.resources.find(r => r.id === id);
  result.about = id => result.review.filter(r => r.id === id);
  result.hits = hits;
  return result;
}
const swap = (pages, id, from, to) => { // Edit one official page the way its owner would.
  const u = /^https/.test(id) ? id : url(id), text = JSON.stringify(pages[u]), a = JSON.stringify(from).slice(1, -1); assert(text.includes(a), 'sample no longer contains: ' + from);
  pages[u] = JSON.parse(text.split(a).join(JSON.stringify(to).slice(1, -1)));
};

test('Nothing changed: every place is confirmed and nothing is published twice', async () => {
  const r = await check();
  assert.deepEqual(r.changes, []); assert.deepEqual(r.review, []); assert.deepEqual(r.flags, []); assert.deepEqual(r.notes, [], 'every place needs a rule');
  assert.deepEqual(r.data.resources.filter(x => x.checked !== DIR.today).map(x => x.id), []); assert.equal(r.confirmed, r.total); assert.equal(r.publish, false);
  assert(r.data.resources.every(x => x.checked === DIR.today));
});
test('A quiet week still refreshes the dates', async () => {
  const quiet = (p, d) => { d.data.resources = d.data.resources.filter(x => !x.id.startsWith('weather-')); d.data.resources.forEach(x => { if (x.id === 'st-anthony-clothing') delete x.notice; }); p[U.hsh].page.alert = []; };
  assert.equal((await check({ today: '2026-12-29', edit: quiet })).publish, false, 'five days with no news');
  const later = await check({ today: '2026-12-30', edit: quiet });
  assert.deepEqual(later.changes, []); assert.equal(later.publish, true); assert.equal(later.data.checked, '2026-12-30');
});
test('New hours on a provider page are applied, with the meal label kept', async () => {
  const r = await check({ edit: p => swap(p, 'martin-meals', 'Monday-Saturday · 12-2 PM', 'Monday-Friday · 11:30 AM-1 PM') });
  assert.deepEqual(r.place('martin-meals').hours, [['12345', '11:30', '13:00', 'lunch']]);
  assert.equal(r.changes.length, 1); assert.equal(r.changes[0].field, 'hours'); assert.equal(r.publish, true);
  assert.match(r.changes[0].to, /周一至周五/);
});
test('City records update hours, phone and extension', async () => {
  const r = await check({ edit: p => { const c = p[url('ap-swords')].page.contact[0].value; c.phone[0].value.phone_number = '628-555-0199'; ['tuesday', 'wednesday'].forEach(d => { c.address[0].value.hours[d].open = '10:00:00'; }); p[url('ap-larkin')].page.contact[0].value.phone[0].value.details = 'Extension: 789'; } });
  assert.equal(r.place('ap-swords').phone, '6285550199');
  assert(sameHours(r.place('ap-swords').hours, [['1', '09:00', '16:00'], ['23', '10:00', '16:00'], ['45', '08:00', '16:00']]));
  assert.equal(r.place('ap-larkin').ext, '789'); assert.deepEqual(r.review, []);
});
test('A phone number that cannot be real is never published', async () => {
  const r = await check({ edit: p => swap(p, 'st-anthony-tech', '415-592-2766', '415-092-2766') });
  assert.equal(r.place('st-anthony-tech').phone, '4155922766'); assert.equal(r.place('st-anthony-tech').unconfirmed, DIR.today);
  assert.equal(r.about('st-anthony-tech').length, 1);
  assert(validPhone('4155922766') && !validPhone('9005551234') && !validPhone('4151234567'));
});
test('Moving house: published only when the city knows the new address', async () => {
  const move = p => { Object.assign(p[url('ap-swords')].page.contact[0].value.address[0].value, { line1: '401 Van Ness Ave.', zip: '94102' }); };
  const known = await check({ edit: move, geocode: async a => (/401 Van Ness/.test(a) ? { lat: 37.7795, lng: -122.4208, area: 'Tenderloin', zip: '94102' } : null) });
  assert.equal(known.place('ap-swords').address, '401 Van Ness Ave., San Francisco, CA 94102'); assert.equal(known.place('ap-swords').lat, 37.7795);
  for (const geocode of [async () => null, async () => ({ lat: 37.8044, lng: -122.2712, zip: '94102' }), async () => ({ lat: 37.7795, lng: -122.4208, zip: '94110' })]) {
    const r = await check({ edit: move, geocode });
    assert.equal(r.place('ap-swords').address, DIR.data.resources.find(x => x.id === 'ap-swords').address); assert(r.place('ap-swords').unconfirmed);
  }
});
test('A page that disappeared warns visitors but never deletes the place', async () => {
  const r = await check({ status: { [url('sobering-center')]: 404 } });
  assert(r.place('sobering-center').unconfirmed); assert.equal(r.about('sobering-center')[0].kind, 'gone'); assert(r.place('awp-dropin'));
});
test('A page that could not be read changes nothing and raises no alarm', async () => {
  for (const s of [403, 500, 'timeout']) {
    const r = await check({ today: '2026-12-25', status: { [url('martin-meals')]: s } });
    assert.deepEqual(r.changes, []); assert.deepEqual(r.review, []); assert(!r.place('martin-meals').unconfirmed);
    assert.equal(r.place('martin-meals').checked, DIR.today, 'the date stays at the last real confirmation'); assert.equal(r.place('dolores').checked, '2026-12-25');
    assert.equal(r.hits.filter(h => h === url('martin-meals')).length, s === 403 ? 1 : 2, 'one retry for passing trouble only');
  }
});
test('A bot check page is not mistaken for new content', async () => {
  const reader = S.makeReader({ pause: 0, fetch: async () => ({ status: 200, ok: true, text: async () => '<title>Just a moment...</title>' + '<p>wait</p>'.repeat(20) }) });
  assert.equal((await reader.page('https://example.org/')).ok, false);
});
const CITY = Object.keys(PAGES).filter(u => new URL(u).host.endsWith('sf.gov')), cityWall = Object.fromEntries(CITY.map(u => [u, 202]));
test('A page shared by several places counts as unreadable for all of them', async () => {
  const shared = url('msc-south'), users = DIR.data.resources.filter(x => x.sources[0].url === shared).map(x => x.id); assert(users.length > 2);
  for (const raw of ['<html><title>SF.gov</title></html>', '<script id="__NEXT_DATA__" type="application/json">{"props":</script>']) {
    const r = await check({ today: '2026-12-25', edit: p => { p[shared] = { raw }; p[U.hsh] = { raw }; } });
    assert.deepEqual(r.review, []); assert.deepEqual(r.flags, []); assert.deepEqual(r.changes, []);
    users.concat('line-hsh').forEach(id => { assert(!r.place(id).unconfirmed, id); assert.equal(r.place(id).checked, DIR.today, id); });
  }
});
test('A site that asks for a human is left alone, and nothing about its places changes', async () => {
  const r = await check({ today: '2026-12-25', status: cityWall });
  assert.deepEqual(r.changes, []); assert.deepEqual(r.review, []); assert.deepEqual(r.flags, []); assert.equal(r.publish, false);
  for (const host of new Set(CITY.map(u => new URL(u).host))) assert.equal(r.hits.filter(h => new URL(h).host === host).length, 1, 'one request, then none: ' + host);
  assert(r.unread.some(u => /人工验证/.test(u.why))); assert.equal(r.place('ap-swords').checked, DIR.today); assert.equal(r.place('martin-meals').checked, '2026-12-25'); assert.equal(r.data.checked, '2026-12-25');
});
test('While a site stays closed to us, the daily job stays alive and ended weather shelters still leave', async () => {
  const r = await check({ today: '2026-12-29', status: cityWall });
  assert.equal(r.data.resources.filter(x => x.id.startsWith('weather-')).length, 0); assert(r.changes.filter(c => c.field === 'removed').length === 5 && r.publish);
  const week = await check({ today: '2027-01-04', status: cityWall, edit: (p, d) => { d.data = structuredClone(r.data); d.state = structuredClone(r.state); } });
  assert.equal(week.publish, true); assert.equal(week.state.published, '2027-01-04');
  const next = await check({ today: '2027-01-05', status: cityWall, edit: (p, d) => { d.data = structuredClone(week.data); d.state = structuredClone(week.state); } });
  assert.equal(next.publish, false, 'once a week is enough');
});
test('Being unreadable for weeks asks a person once, in the same words every day', async () => {
  const quiet = p => { p[U.hsh].page.alert = []; }, one = await check({ today: '2027-02-20', status: { [url('martin-meals')]: 403 }, edit: quiet }), item = one.review.filter(x => x.kind === 'unread');
  assert.equal(item.length, 1); assert.match(item[0].what, /2026-12-24.*Martin de Porres/); assert.equal((await check({ today: '2027-01-14', status: { [url('martin-meals')]: 403 }, edit: quiet })).review.filter(x => x.kind === 'unread').length, 0);
  const a = await check({ today: '2027-02-20', status: cityWall }), b = await check({ today: '2027-02-21', status: cityWall }), said = r => r.review.filter(x => x.kind === 'unread').map(x => x.what).join();
  assert.equal(a.review.filter(x => x.kind === 'unread').length, 1, 'one item for the whole site'); assert.equal(said(a), said(b));
});
test('Text-only pages are rebuilt on the day a seasonal shelter starts or ends', async () => {
  const at = (from, to) => check({ today: to, edit: (p, d) => { p[U.hsh].page.alert = []; d.data.resources = d.data.resources.filter(x => !x.id.startsWith('weather-') && !x.notice); d.data.checked = from; Object.keys(p).forEach(u => { if (p[u].lines) p[u].lines = p[u].lines.filter(l => !T.closures([l], from)); if (p[u].page && p[u].page.alert) p[u].page.alert = []; }); } });
  const same = await at('2027-01-19', '2027-01-20'), turn = await at('2027-01-21', '2027-01-22');
  assert.deepEqual(same.changes, []); assert.equal(same.publish, false); assert.deepEqual(turn.changes, []); assert.equal(turn.publish, true);
});
test('Rules our notes rely on: missing wording warns, returning wording clears it', async () => {
  const gone = p => swap(p, 'hygiene-hub', 'Sign ups begin at 6:00am', 'Sign ups begin at 7:00am'), r = await check({ edit: gone });
  assert(r.place('hygiene-hub').unconfirmed); assert.equal(r.about('hygiene-hub')[0].kind, 'note'); assert.equal(r.publish, true);
  const back = await check({ edit: (p, d) => { d.data.resources.find(x => x.id === 'hygiene-hub').unconfirmed = '2026-12-20'; } });
  assert(!back.place('hygiene-hub').unconfirmed); assert.deepEqual(back.flags, ['hygiene-hub']); assert.equal(back.publish, true);
});
test('Temporary closings appear with dates and leave by themselves', async () => {
  const line = 'We will be closed January 4 through January 8 for repairs.';
  const r = await check({ edit: p => p[url('st-anthony-tech')].lines.push(line) });
  assert.deepEqual(r.place('st-anthony-tech').notice, { text: line, until: '2027-01-08', closed: [['2027-01-04', '2027-01-08']] });
  assert.deepEqual(DIR.data.resources.find(x => x.id === 'martin-meals').notice.closed, [['2026-12-25', '2027-01-11']]);
  const over = await check({ today: '2027-01-12', status: { [url('martin-meals')]: 403 }, edit: p => { p[U.hsh].page.alert = []; } });
  assert(!over.place('martin-meals').notice, 'an expired notice goes even when the page cannot be read');
  const office = await check({ edit: p => p[url('st-anthony-tech')].lines.push('Our administrative offices will be closed January 4.') });
  assert(!office.place('st-anthony-tech').notice); assert.equal(office.about('st-anthony-tech')[0].kind, 'notice');
});
test('A notice without an end date stays put instead of changing every day', async () => {
  const add = p => { p[url('ap-swords')].page.alert = [{ type: 'alert', value: { title: '', description: '<p>Use the side entrance on Russ Street.</p>', start_date: null, expiration_date: null } }]; };
  const first = await check({ edit: add }); assert.equal(first.changes.length, 1); assert.equal(first.place('ap-swords').notice.until, '2027-01-07'); assert(!first.place('ap-swords').notice.closed);
  const again = await check({ today: '2026-12-28', edit: (p, d) => { add(p); d.data = structuredClone(first.data); d.state = structuredClone(first.state); } }); assert(!again.changes.some(c => c.id === 'ap-swords'));
  const late = await check({ today: '2027-01-05', edit: (p, d) => { add(p); d.data = structuredClone(first.data); d.state = structuredClone(first.state); } }); assert.equal(late.place('ap-swords').notice.until, '2027-01-19');
});
test('A city page that now belongs to someone else changes nothing', async () => {
  const swapped = (p, d) => { d.state.titles = { 'ap-swords': 'Swords to Plowshares Veterans Access Point' }; const page = p[url('ap-swords')].page; page.title = 'Homelessness and Supportive Housing'; page.contact[0].value.address[0].value.line1 = '440 Turk St.'; page.contact[0].value.phone[0].value.phone_number = '628-652-7700'; };
  const r = await check({ edit: swapped, geocode: async () => ({ lat: 37.7824, lng: -122.4161, zip: '94102' }) }); assert.equal(r.changes.length, 0); assert.equal(r.place('ap-swords').phone, '4157278387'); assert.match(r.about('ap-swords')[0].what, /换了机构/);
});
test('City food list: a place that leaves is warned about, then removed; one that returns is cleared', async () => {
  const drop = p => { p[U.cityFood].cards = p[U.cityFood].cards.filter(c => !/curry-senior/.test(c)); };
  const day1 = await check({ edit: drop }); assert(day1.place('city-curry').unconfirmed); assert.equal(day1.changes.length, 0);
  const since = when => (p, d) => { drop(p); d.data.resources.find(x => x.id === 'city-curry').unconfirmed = when; };
  assert((await check({ edit: since('2026-12-22') })).place('city-curry'));
  const day4 = await check({ edit: since('2026-12-21') }); assert(!day4.place('city-curry')); assert.equal(day4.changes[0].field, 'removed'); assert(!('city-curry' in day4.state.prints));
  const back = await check({ edit: (p, d) => { d.data.resources.find(x => x.id === 'city-curry').unconfirmed = '2026-12-21'; } }); assert(!back.place('city-curry').unconfirmed);
});
test('City food list: new places are added only with a verified address', async () => {
  const add = p => { const c = p[U.cityFood].cards.find(x => /curry-senior/.test(x)); p[U.cityFood].cards.push(c.replace(/curry-senior-center-tenderloin-groceries/g, 'new-hope-pantry-groceries').replace(/Curry Senior Center \(Tenderloin\)/g, 'New Hope Pantry').replace('520 Turk Street', '100 Test Street')); };
  const r = await check({ edit: add, geocode: async () => ({ lat: 37.78, lng: -122.41, area: 'Tenderloin', zip: '94102' }) }), n = r.place('city-new-hope-pantry-groceries');
  assert.equal(n.name, 'New Hope Pantry · Groceries'); assert.equal(n.address, '100 Test Street, San Francisco, CA 94102'); assert.equal(n.zh.note, '限邮编 94102 的居民。'); assert.equal(r.changes[0].field, 'added');
  const no = await check({ edit: add }); assert(!no.place('city-new-hope-pantry-groceries')); assert.equal(no.review[0].kind, 'new');
});
test('City food list: changed eligibility is translated, or shown as published and queued', async () => {
  const known = await check({ edit: p => { p[U.cityFood].cards = p[U.cityFood].cards.map(c => (/curry-senior/.test(c) ? c.replace('Resident of 94102', 'Resident of 94102 or 94103') : c)); } });
  assert.equal(known.place('city-curry').en.note, 'Residents of 94102 or 94103.'); assert.equal(known.place('city-curry').es.note, 'Residentes de 94102 o 94103.'); assert.deepEqual(known.review, []);
  const odd = await check({ edit: p => { p[U.cityFood].cards = p[U.cityFood].cards.map(c => (/curry-senior/.test(c) ? c.replace('Resident of 94102', 'Bring a library card') : c)); } });
  assert.match(odd.place('city-curry').zh.note, /Bring a library card/); assert.equal(odd.review[0].kind, 'translate');
});
test('Restrooms: new hours, a closure, and a new location', async () => {
  const r = await check({ edit: p => { swap(p, U.pitStop, 'Myrtle and Larkin streets - Daily - 7am to 7pm', 'Myrtle and Larkin streets - Daily - 7am to 9pm'); swap(p, U.pitStop, '344 14th St. - Daily - 7am to 3pm', '344 14th St. - Closed for repairs'); p[U.pitStop].lines.splice(3, 0, 'Fell and Laguna streets - Daily - 8am to 6pm'); }, crossing: async (a, b) => (a === 'Fell Street' && b === 'Laguna Street' ? { lat: 37.7757, lng: -122.4262 } : null) });
  assert.deepEqual(r.place('pit-myrtle-larkin').hours, [['0123456', '07:00', '21:00']]); assert(r.place('pit-14th').notice.closed);
  assert.equal(r.place('pit-fell-and-laguna').name, 'Pit Stop · Fell & Laguna'); assert.deepEqual(r.review, []);
  const still = await check({ today: '2026-12-27', edit: (p, d) => { swap(p, U.pitStop, '344 14th St. - Daily - 7am to 3pm', '344 14th St. - Closed for repairs'); d.data.resources.find(x => x.id === 'pit-14th').notice = structuredClone(r.place('pit-14th').notice); } }); assert(!still.changes.some(c => c.id === 'pit-14th'), 'a closure that goes on is not news every day');
  const next = await check({ edit: (p, d) => { p[U.pitStop].lines.splice(3, 0, 'Fell and Laguna streets - Daily - 8am to 6pm'); d.data = structuredClone(r.data); swap(p, U.pitStop, 'Myrtle and Larkin streets - Daily - 7am to 7pm', 'Myrtle and Larkin streets - Daily - 7am to 9pm'); } });
  assert(next.place('pit-fell-and-laguna') && !next.place('pit-fell-and-laguna').unconfirmed, 'a place added by the tool keeps being checked'); assert(!next.place('pit-14th').notice);
});
test('Winter shelter: next season replaces this one', async () => {
  const r = await check({ today: '2027-10-28', geocode: async a => (/500 Church/.test(a) ? { lat: 37.7626, lng: -122.4281, area: 'Mission', zip: '94114' } : null), edit: p => {
    p[U.hsh].page.alert = []; const t = p[U.winter].page.content.find(b => b.type === 'table').value.table;
    t.rows = [{ values: ['<p>November 22, 2027 – January 2, 2028</p>', '<p><b>Saint Mary’s Cathedral</b></p><p>1111 Gough St. @ Geary</p>', '<p>75</p>'] }, { values: ['<p>January 3, 2028 – March 26, 2028</p>', '<p><b>Mission Hall</b></p><p>500 Church St.</p>', '<p>40</p>'] }];
  } });
  const w = r.data.resources.filter(x => x.id.startsWith('winter-')); assert.equal(w.length, 2);
  assert.deepEqual(w[0].active, ['2027-11-22', '2028-01-02']); assert.match(w[0].zh.note, /2027 年 11 月 22 日至 2028 年 1 月 2 日，75 个床位/); assert.equal(w[1].address, '500 Church St, San Francisco, CA 94114');
});
test('Weather shelters: added while active, removed afterwards, linked when unreadable', async () => {
  const w = DIR.data.resources.filter(x => x.id.startsWith('weather-')); assert.equal(w.length, 5);
  const over = await check({ today: '2026-12-29', edit: p => { p[U.hsh].page.alert = []; } }); assert.equal(over.data.resources.filter(x => x.id.startsWith('weather-')).length, 0);
  const expired = await check({ today: '2026-12-29' }); assert.equal(expired.data.resources.filter(x => x.id.startsWith('weather-')).length, 0, 'also when the city forgets to take the alert down');
  const link = JSON.parse(JSON.stringify(PAGES[U.hsh])).page.alert[0].value.description.match(/href="([^"]+)"/)[1];
  const forgotten = await check({ today: '2027-01-05', edit: p => { p[U.hsh].page.alert[0].value.expiration_date = null; } }); assert.equal(forgotten.data.resources.filter(x => x.id.startsWith('weather-')).length, 0, 'no end date, but every listed day has passed');
  const odd = await check({ edit: p => { p['https://www.sf.gov' + link] = { page: { title: 'Activation', lines: ['Call 311 for shelter tonight.'] } }; } });
  assert.deepEqual(odd.data.resources.filter(x => x.id.startsWith('weather-')).map(x => x.id), ['weather-notice']); assert.match(odd.place('weather-notice').url, /^https:\/\/www\.sf\.gov\//); assert(odd.about('weather-notice').length);
});
test('Food Bank: normal changes are published, a broken export is not', async () => {
  const ok = await check({ edit: (p, d) => { const l = structuredClone(d.foodbank.places); l[5].status = l[5].status === 'waitlist' ? 'enrolling' : 'waitlist'; l.pop(); d.food = rawFood(l, '2026-12-23T00:00:00.000Z'); } });
  assert.equal(ok.changes.length, 1); assert.match(ok.changes[0].to, /移除 1 个/); assert.match(ok.changes[0].to, /名额状态变化 1 个/);
  const few = await check({ edit: (p, d) => { d.food = rawFood(d.foodbank.places.slice(0, 12), '2026-12-23T00:00:00.000Z'); } }); assert.equal(few.changes.length, 0); assert.equal(few.review[0].id, 'foodbank');
  const old = await check({ edit: (p, d) => { d.food = rawFood(d.foodbank.places.slice(3), '2025-01-01T00:00:00.000Z'); } }); assert.equal(old.changes.length, 0);
  const moved = await check({ edit: (p, d) => { p[U.foodConfig].raw = "sitesUrl: 'data/sites.json',"; d.moved = d.food; d.foodbank.source = 'https://foodlocator.sfmfoodbank.org/data/sites.json'; } }); assert.equal(moved.foodbank.source, 'https://foodlocator.sfmfoodbank.org/data/sites.json');
});
test('Too many changes at once are held back unless a person insists', async () => {
  const shift = p => { p[U.pitStop].lines = p[U.pitStop].lines.map(l => l.replace(/ - (Daily|Open|9am).*$/, ' - Daily - 1am to 2am')); };
  const r = await check({ edit: shift }); assert.equal(r.changes.length, 0); assert.equal(r.review[0].id, 'mass-change'); assert.equal(r.publish, false);
  assert.deepEqual(r.place('pit-market-castro').hours, [['0123456', '08:00', '20:00']]);
  assert((await check({ edit: shift, force: true })).changes.length > 10);
});
test('If most pages stop matching, the site is not covered in warnings', async () => {
  const r = await check({ edit: p => { Object.keys(p).forEach(u => { if (p[u].lines && u !== U.pitStop) p[u].lines = Array(12).fill('We have a new website'); if (p[u].page && p[u].page.contact) p[u].page.contact = []; }); } });
  assert.equal(r.review[0].id, 'mass-trouble'); assert(r.data.resources.every(x => !x.unconfirmed)); assert.equal(r.changes.length, 0);
});
test('A redesigned list is not read as an empty one', async () => {
  const r = await check({ edit: p => { p[U.cityFood].cards = p[U.cityFood].cards.slice(0, 3); p[U.pitStop].lines = ['MAP', 'Castro', 'Market and Castro streets - Daily - 8am to 8pm', 'THE PIT STOP STORY']; } });
  assert.equal(r.changes.length, 0); assert(r.data.resources.every(x => !x.unconfirmed)); assert.deepEqual(r.review.map(x => x.kind), ['list', 'list']);
});
test('Hours helpers', () => {
  assert.deepEqual(tidyHours([['1', '09:00', '12:00'], ['2', '09:00', '12:00'], ['1', '13:00', '17:00'], ['2', '13:00', '17:00']]), [['12', '09:00', '12:00'], ['12', '13:00', '17:00']]);
  assert(!validHours([['1', '09:00', '09:10']])); assert(!validHours([['1', '22:00', '06:00']], false)); assert(validHours([['1', '22:00', '06:00']], true)); assert(!validHours([]));
});
test('Reading days, times and dates the way people write them', () => {
  const eq = (a, b) => assert.deepEqual(a, b);
  eq(T.rangesIn('Dinner: 3:30 - 5:00 pm'), [['15:30', '17:00']]); eq(T.rangesIn('12-2 PM'), [['12:00', '14:00']]); eq(T.rangesIn('11:30 - 1:00 pm'), [['11:30', '13:00']]); eq(T.rangesIn('10 - 12 pm'), [['10:00', '12:00']]);
  eq(T.rangesIn('8:00 AM - 12:00 AM'), [['08:00', '24:00']]); eq(T.rangesIn('6:00 p.m. to 8:00 a.m.'), [['18:00', '08:00']]); eq(T.rangesIn('children 0-17 years old'), []);
  eq(T.daysIn('Monday, Tuesday, Thursday, Friday'), '1245'); eq(T.daysIn('Monday through Friday'), '12345'); eq(T.daysIn('Saturday & Sunday'), '06'); eq(T.daysIn('Mon - Sun'), '0123456');
  eq(T.closures(['closed 12/23/26 through 12/28/26, 12/31/26, and 1/1/2027.'], '2026-12-24').closed, [['2026-12-23', '2026-12-28'], ['2026-12-31', '2027-01-01']]);
  eq(T.closures(['We will be closed on the following holidays in 2024:', 'Christmas (Wednesday, December 25)'], '2026-12-24'), null); eq(T.closures(['Closed: 11:30 am to 12:30 pm for lunch'], '2026-12-24'), null);
  eq(T.phonesIn('(415) 621-2929, 415.621.2929, 415 734 4200, 1-800-735-2929, 12/20/2026'), ['4156212929', '4156212929', '4157344200', '8007352929']);
});
test('The issue opens, stays quiet, updates and closes', async () => {
  const calls = [], open = [], call = async (method, route, payload) => { calls.push(method + ' ' + route.replace(/\?.*/, '')); if (method === 'GET') return open; if (method === 'POST' && route === '/issues') { open.push({ number: 7, title: payload.title, body: payload.body }); return open[0]; } if (method === 'PATCH') { Object.assign(open[0], payload); if (payload.state === 'closed') open.length = 0; } return {}; };
  const item = { id: 'glide', name: 'GLIDE @someone <img src=x>', kind: 'fact', what: '电话 `rm -rf` | [x](http://evil)', url: 'https://www.glide.org/' };
  assert.equal(await Issue.sync({ review: [] }, call), 'nothing to report'); assert.equal(await Issue.sync({ review: [item] }, call), 'opened #7');
  assert(!/@someone|<img|http:\/\/evil/.test(open[0].body)); assert.equal(await Issue.sync({ review: [item] }, call), 'unchanged #7');
  assert.equal(await Issue.sync({ review: [item, Object.assign({}, item, { id: 'dolores' })] }, call), 'updated #7'); assert.equal(await Issue.sync({ review: [] }, call), 'closed #7');
  assert.equal(calls.filter(c => c === 'POST /issues').length, 1);
});
test('The check on the owner’s computer uploads news, open questions and refreshed dates, but not every day', async () => {
  const before = d => ({ data: d || DIR.data, state: DIR.state, log: '' });
  const calm = await check({ today: '2026-12-25' }); assert(Home.toUpload(before(), calm, '2026-12-25') === null);
  const quiet = (p, d) => { p[U.hsh].page.alert = []; d.data.resources = d.data.resources.filter(x => !x.id.startsWith('weather-')); delete d.data.resources.find(x => x.id === 'st-anthony-clothing').notice; };
  const week = await check({ today: '2026-12-30', edit: quiet }), sent = Home.toUpload(before(), week, '2026-12-30'); assert(sent, 'dates are refreshed before visitors would see them age'); assert.equal(JSON.parse(sent.files['data/auto-state.json']).pending, true); assert(!('UPDATES.md' in sent.files));

  const asks = p => swap(p, 'line-shelter', '9:00am to 5:00pm, Monday', '10:00am to 5:00pm, Monday'), odd = await check({ edit: asks }), up = Home.toUpload(before(), odd, DIR.today), state = JSON.parse(up.files['data/auto-state.json']);
  assert.equal(state.home.review.length, 1); assert.match(up.message, /^Home update 2026-12-24: review flags/);
  const again = await check({ today: '2026-12-25', edit: (p, d) => { asks(p); d.data = JSON.parse(up.files['data/resources.json']); d.state = state; } }); assert(Home.toUpload({ data: JSON.parse(up.files['data/resources.json']), state, log: '' }, again, '2026-12-25') === null, 'the same question is not sent twice');
  // GitHub cannot read that page, so it keeps asking until this computer has seen it settled.
  const cloud = await check({ today: '2026-12-25', status: cityWall, edit: (p, d) => { d.data = JSON.parse(up.files['data/resources.json']); d.state = state; } });
  assert.deepEqual(R.stillOpen(cloud.state.home, cloud).map(x => x.id), ['line-shelter']); assert.deepEqual(R.stillOpen(state.home, again), [], 'where the page can be read, its own answer counts'); assert(cloud.place('line-shelter').unconfirmed);
});
test('The public log keeps one block per day, whatever the line endings', () => {
  const one = R.addToLog('', [{ name: 'A', field: 'hours', from: '1', to: '2', url: 'https://a.example/' }], '2026-12-24'), two = R.addToLog(one.replace(/\n/g, '\r\n'), [{ name: 'B <x>', field: 'phone', from: '3', to: '4', url: 'https://b.example/' }], '2026-12-24'), three = R.addToLog(two, [{ name: 'C', field: 'phone', from: '5', to: '6', url: 'https://c.example/' }], '2026-12-25');
  assert.equal((three.match(/^# /gm) || []).length, 1); assert.deepEqual(three.match(/^## .*$/gm), ['## 2026-12-25', '## 2026-12-24']); assert(!/\r|<x>/.test(three)); assert.equal((three.match(/^- /gm) || []).length, 3);
});
test('A failed upload is explained', () => {
  assert.equal(Home.pushProblem("fatal: could not read Username for 'https://github.com': terminal prompts disabled"), 'signin'); assert.equal(Home.pushProblem('fatal: Cannot prompt because user interactivity has been disabled.'), 'signin');
  assert.equal(Home.pushProblem(' ! [rejected]  abc -> main (fetch first)'), 'moved'); assert.equal(Home.pushProblem("fatal: unable to access 'https://github.com/': Could not resolve host: github.com"), 'other');
});
test('Windows accepts the daily task as written (it is not created here)', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const out = Home.powershell(Home.TASK_SCRIPT + '[pscustomobject]@{ run = $a.Execute; args = $a.Arguments; dir = $a.WorkingDirectory; at = $t.StartBoundary; late = $s.StartWhenAvailable; battery = $s.DisallowStartIfOnBatteries; limit = $s.ExecutionTimeLimit; about = $env:SF_ABOUT } | ConvertTo-Json -Compress', Home.taskValues('C:\\Program Files\\nodejs\\node.exe', "C:\\It's 这里\\tools\\home-check.cjs")), task = JSON.parse(out);
  assert.match(task.run, /System32\\conhost\.exe$/i); assert.equal(task.args, '--headless "C:\\Program Files\\nodejs\\node.exe" "C:\\It\'s 这里\\tools\\home-check.cjs"'); assert.equal(task.dir, "C:\\It's 这里"); assert.match(task.at, /T12:10:00$/); assert.equal(task.late, true); assert.equal(task.battery, false); assert.equal(task.limit, 'PT10M'); assert.match(task.about, /市政府/);
  // Looking for a task that does not exist is not a failure; a real one is reported in words.
  assert.equal(Home.powershell('$t = Get-ScheduledTask -TaskName $env:SF_TASK -ErrorAction SilentlyContinue; if ($t) { 1 }', { SF_TASK: 'SF Neighbor no such task' }), ''); assert.throws(() => Home.powershell("throw 'refused'"), /没有设好（refused/);
});
