'use strict';
// Compares the directory with the official pages and decides what may change.
//
//   Page could not be read        -> keep everything, try again next time.
//   Fact read, same as published  -> mark the place as confirmed today.
//   Fact read, different, valid   -> update the place and log it.
//   Page read, fact not found     -> keep the value, warn visitors to call first, ask a person.
//   Unusually many changes        -> publish none of them, ask a person.
//
// No network or file access here: pages and coordinates are passed in, so every case can be tested.
const C = require('../../js/core.js'), T = require('./text.cjs'), S = require('./sources.cjs');
const { daysBetween, streetKey, zipOf } = T;

const AREA_CODES = new Set(['415', '628', '510', '341', '650', '925', '707', '408', '669', '800', '833', '844', '855', '866', '877', '888']);
const validPhone = n => /^[2-9]\d{2}[2-9]\d{6}$/.test(n) && AREA_CODES.has(n.slice(0, 3));
const inCity = p => p && p.lat > 37.70 && p.lat < 37.85 && p.lng > -122.53 && p.lng < -122.35;
const ASK_AFTER = 21, KEEP_ALIVE = 6; // Days without a reading before a person is asked; days between commits at most.
const mins = t => +t.slice(0, 2) * 60 + +t.slice(3);
const often = w => JSON.stringify(w[4] || null);
const cells = hours => (hours || []).flatMap(w => [...w[0]].map(d => d + '|' + w[1] + '|' + w[2] + '|' + often(w))).sort().join(' ');
const sameHours = (a, b) => cells(a) === cells(b);
function tidyHours(hours, old) { // Group days that share a window; keep the meal label when there is only one.
  const labels = new Set((old || []).map(w => w[3] || '')), label = labels.size === 1 ? [...labels][0] : '';
  const groups = new Map();
  hours.forEach(w => { const meal = w[3] || label || null, k = [w[1], w[2], meal, often(w)].join('|'); if (!groups.has(k)) groups.set(k, { w, meal, days: new Set() }); [...w[0]].forEach(d => groups.get(k).days.add(d)); });
  const first = g => Math.min(...[...g.days].map(d => (+d + 6) % 7));
  return [...groups.values()].sort((a, b) => first(a) - first(b) || mins(a.w[1]) - mins(b.w[1])).map(g => { const out = [[...g.days].sort().join(''), g.w[1], g.w[2]]; if (g.w[4]) out.push(g.meal, g.w[4]); else if (g.meal) out.push(g.meal); return out; });
}
function validHours(hours, overnight) {
  return Array.isArray(hours) && hours.length > 0 && hours.length <= 42 && hours.every(w => {
    if (!/^[0-6]{1,7}$/.test(w[0]) || !/^\d\d:\d\d$/.test(w[1]) || !/^\d\d:\d\d$/.test(w[2])) return false;
    const o = mins(w[1]), c = mins(w[2]), len = c > o ? c - o : c + 1440 - o;
    return o < 1440 && c <= 1440 && o !== c && len >= 30 && (c > o || overnight);
  });
}
const hoursZh = hours => C.hoursText({ hours }, 'zh') || '（无）';

async function run(input) {
  const { reader, geocode, crossing, today, force } = input;
  const data = structuredClone(input.data), state = Object.assign({ prints: {}, titles: {}, todo: {} }, structuredClone(input.state || {}));
  let foodbank = structuredClone(input.foodbank);
  const all = data.resources, by = id => all.find(r => r.id === id);
  const updates = [], review = [], read = new Set(), trouble = new Map(), unread = new Map(), notes = [];
  const mainUrl = r => (r.sources && r.sources[0] && r.sources[0].url) || '';
  const problem = (r, what, kind) => { if (!trouble.has(r.id)) trouble.set(r.id, []); trouble.get(r.id).push(what); review.push({ id: r.id, name: r.name, kind: kind || 'fact', what, url: mainUrl(r) }); };
  const update = (r, field, from, to, apply, big) => updates.push({ id: r.id, name: r.name, field, from, to, url: mainUrl(r), apply, big: !!big });
  const place = async (street, zip) => { // Reuse known coordinates before asking the city database.
    const known = all.find(r => r.address && streetKey(r.address) === streetKey(street) && C.hasPoint(r) && (!zip || zipOf(r.address) === zip));
    if (known) return { address: known.address, lat: known.lat, lng: known.lng, area: known.area };
    const hit = await geocode(street + ', San Francisco, CA' + (zip ? ' ' + zip : ''));
    if (!inCity(hit) || (zip && hit.zip !== zip)) return null;
    return { address: street + ', San Francisco, CA ' + (zip || hit.zip), lat: hit.lat, lng: hit.lng, area: hit.area };
  };

  /* Checks shared by every kind of source ------------------------------- */
  function checkPhone(r, page, find) {
    if (!r.phone || r.phone.length !== 10 || page.hasPhone(r.phone)) return;
    let n = null; try { n = find(); } catch (e) { if (!(e instanceof T.NotFound)) throw e; }
    if (n && validPhone(n)) update(r, 'phone', C.formatPhone(r.phone), C.formatPhone(n), x => { x.phone = n; }, true);
    else problem(r, '官网上找不到电话 ' + C.formatPhone(r.phone) + (n ? '，新号码 ' + n + ' 不像有效号码' : ''));
  }
  function checkHours(r, hours) {
    if (sameHours(hours, r.hours)) return;
    const overnight = ['restroom', 'shelter'].includes(r.type);
    if (!validHours(hours, overnight)) { problem(r, '官网时间读出来不合理：' + JSON.stringify(hours)); return; }
    const next = tidyHours(hours, r.hours);
    update(r, 'hours', hoursZh(r.hours), hoursZh(next), x => { x.hours = next; }, true);
  }
  async function checkAddress(r, official) {
    if (!r.address || !official || (streetKey(official) === streetKey(r.address) && (!zipOf(official) || zipOf(official) === zipOf(r.address)))) return;
    const hit = await place(official.split(',')[0], zipOf(official));
    if (!hit) { problem(r, '官网地址变成“' + official + '”，但在市政府地址库里查不到'); return; }
    update(r, 'address', r.address, hit.address, x => { Object.assign(x, hit); }, true);
  }
  function checkNotice(r, found) { // Temporary closings, with an end date.
    const old = r.notice || null;
    if (found && found.doubt) { if (!old) review.push({ id: r.id, name: r.name, kind: 'notice', what: '官网提到关闭，但可能只是办公室：“' + found.text + '”', url: mainUrl(r) }); found = null; }
    const next = found ? { text: found.text, until: found.until || found.closed[found.closed.length - 1][1] } : null;
    if (next && found.closed) next.closed = found.closed;
    // Dates that have passed drop out of what the page parser returns; that alone is not news.
    if (next && old && next.text === old.text && (next.until === old.until || (found.open && daysBetween(today, old.until) >= 4))) return;
    if (next && old && found.open && next.text === old.text && next.closed && old.closed) next.closed[0][0] = old.closed[0][0]; // Still closed: keep the first day.
    if (!next && !old) return;
    // A page that no longer matches anything we know is no proof that a closing was called off.
    if (!next && old.until >= today && trouble.has(r.id)) return;
    update(r, 'notice', old ? old.text : '（无）', next ? next.text : '（已撤下）', x => { if (next) x.notice = next; else delete x.notice; });
  }
  async function pagesOf(r) {
    const out = [];
    for (const s of r.sources) { const p = await reader.page(s.url); out.push(p); if (!p.ok) unread.set(s.url, p.why); }
    return out;
  }
  const guard = async (r, job) => { try { await job(); } catch (e) { if (!(e instanceof T.NotFound)) throw e; problem(r, e.message); } };

  /* 1. Food Bank: the whole list is replaced by the Food Bank's own export. */
  await (async () => {
    const cfg = await reader.read(S.URLS.foodConfig), m = cfg.ok && cfg.body.match(/sitesUrl:\s*['"]([^'"]+)['"]/);
    const url = m ? new URL(m[1], 'https://foodlocator.sfmfoodbank.org/').href : foodbank.source, file = await reader.read(url);
    const item = { id: 'foodbank', name: 'Food Bank 领取点列表', sources: [{ url: 'https://foodlocator.sfmfoodbank.org/' }] };
    if (!file.ok) { unread.set(url, file.why); return; }
    let places, json;
    try { json = JSON.parse(file.body); places = C.pantriesFromExport(json).map(p => { if (p.info) p.info = { en: p.info.en, es: p.info.es, zh: p.info.zh }; return p; }); } catch (e) { problem(item, 'Food Bank 数据格式变了，读不出来'); return; }
    if (places.length < Math.max(40, foodbank.places.length * 0.6)) { problem(item, 'Food Bank 列表突然只剩 ' + places.length + ' 个地点（原来 ' + foodbank.places.length + ' 个），先不更新'); return; }
    if (String(json.generated_at) < String(foodbank.generated)) return;
    const old = new Map(foodbank.places.map(p => [p.id, p])), now = new Map(places.map(p => [p.id, p])), both = places.filter(p => old.has(p.id));
    const added = places.filter(p => !old.has(p.id)), gone = foodbank.places.filter(p => !now.has(p.id)), diff = f => both.filter(p => f(p) !== f(old.get(p.id))).length;
    const parts = [added.length && '新增 ' + added.length + ' 个（' + added.map(p => p.name).slice(0, 4).join('、') + '）', gone.length && '移除 ' + gone.length + ' 个（' + gone.map(p => p.name).slice(0, 4).join('、') + '）', diff(p => p.access) && '名额状态变化 ' + diff(p => p.access) + ' 个', diff(p => p.day + p.start + p.end) && '时间变化 ' + diff(p => p.day + p.start + p.end) + ' 个', diff(p => p.address + p.phone) && '地址或电话变化 ' + diff(p => p.address + p.phone) + ' 个', diff(p => p.next.join()) && '领取日期更新 ' + diff(p => p.next.join()) + ' 个'].filter(Boolean);
    const next = { source: url, generated: json.generated_at, places };
    if (JSON.stringify(places) !== JSON.stringify(foodbank.places) || url !== foodbank.source) update(item, 'list', '导出于 ' + String(foodbank.generated).slice(0, 10), '导出于 ' + String(json.generated_at).slice(0, 10) + (parts.length ? '：' + parts.join('，') : ''), () => { foodbank = next; });
    else foodbank = next;
  })();

  /* 2. The city's free food list: may add, change and remove places. ------ */
  const cityPage = await reader.page(S.URLS.cityFood);
  let cityRows = null;
  if (!cityPage.ok) unread.set(S.URLS.cityFood, cityPage.why);
  else try { cityRows = S.cityFoodList(cityPage.page.html); } catch (e) { if (!(e instanceof T.NotFound)) throw e; review.push({ id: 'city-food', name: '市政府免费食物列表', kind: 'list', what: e.message, url: S.URLS.cityFood }); }
  const cityOwned = r => mainUrl(r) === S.URLS.cityFood;
  async function checkCityFood(r) {
    if (!cityRows) return;
    const row = cityRows.find(x => x.id === r.id);
    if (!row) { leave(r, '市政府免费食物列表'); return; }
    checkHours(r, row.hours); await checkAddress(r, row.address);
    const print = [row.comment, row.note].filter(Boolean).join(' | '), was = state.prints[r.id];
    if (was !== undefined && was !== print) {
      const e = S.eligibility(row.note, row.comment);
      update(r, 'note', was || '（无）', print || '（无）', x => { ['en', 'es', 'zh'].forEach(l => { x[l] = { note: e[l] }; }); x.access = e.access; state.prints[r.id] = print; if (!e.exact) state.todo[r.id] = '资格要求改了，中文和西班牙文暂时显示英文原文，需要翻译：“' + row.note + '”'; });
    } else state.prints[r.id] = print;
    const src = S.PHONE_SOURCE[r.id];
    if (src && r.sources[1]) { const own = await reader.page(r.sources[1].url); if (own.ok) { const [p, label, n] = src([null, own.page]); checkPhone(r, p, () => p.phone(label, n)); } else unread.set(r.sources[1].url, own.why); }
    if (r.id === 'city-richmond' && !foodbank.places.some(p => p.phone === r.phone)) problem(r, 'Food Bank 数据里找不到电话 ' + C.formatPhone(r.phone));
    read.add(r.id);
  }
  function leave(r, listName) { // Gone from an official list: warn at once, remove after three days.
    read.add(r.id);
    if (r.unconfirmed && daysBetween(r.unconfirmed, today) >= 3) update(r, 'removed', '在列表中', '官方列表已撤下，已从网站移除', x => { x.gone = true; }, true);
    else problem(r, '已经不在' + listName + '上；如果 3 天后仍然不在，会自动移除', 'gone');
  }
  async function addCityFood() {
    for (const row of cityRows || []) {
      if (by(row.id) || S.PROVIDER_PAGE.has(row.id)) continue;
      const hit = await place(row.address.split(',')[0], zipOf(row.address)), e = S.eligibility(row.note, row.comment), type = /meals/i.test(row.title) && !/groceries/i.test(row.title) ? 'meals' : 'foodbank';
      const fresh = { id: row.id, type, name: row.title.replace(/\s*-\s*(Groceries|Meals)\s*$/i, ' · $1').replace(/'/g, '’'), address: hit && hit.address, phone: null, access: e.access, city: type === 'foodbank' || undefined, hours: tidyHours(row.hours), sources: [{ name: 'SF Human Services · Free Food', url: S.URLS.cityFood }], en: { note: e.en }, es: { note: e.es }, zh: { note: e.zh }, lat: hit && hit.lat, lng: hit && hit.lng, area: hit && hit.area, checked: today };
      if (!hit || !validHours(row.hours)) { review.push({ id: row.id, name: row.title, kind: 'new', what: '市政府列表新增了这个地点，但' + (hit ? '时间' : '地址') + '无法确认，没有自动加入', url: S.URLS.cityFood }); continue; }
      update(fresh, 'added', '（无）', row.address + '，' + hoursZh(row.hours), () => { all.push(fresh); state.prints[row.id] = [row.comment, row.note].filter(Boolean).join(' | '); if (!e.exact) state.todo[row.id] = '新地点的资格要求需要翻译：“' + row.note + '”'; });
    }
  }

  /* 3. Public restrooms --------------------------------------------------- */
  const pitPage = await reader.page(S.URLS.pitStop);
  let pits = null;
  if (!pitPage.ok) unread.set(S.URLS.pitStop, pitPage.why);
  else try { pits = S.pitStops(pitPage.page); } catch (e) { if (!(e instanceof T.NotFound)) throw e; review.push({ id: 'pit-stops', name: '公共厕所列表', kind: 'list', what: e.message, url: S.URLS.pitStop }); }
  function checkPit(r) {
    if (!pits) return;
    const row = pits.find(x => x.id === r.id || 'pit-' + x.key.replace(/[^a-z0-9]+/g, '-') === r.id);
    if (!row) { leave(r, '公共厕所列表'); return; }
    read.add(r.id);
    if (row.shut) checkNotice(r, { text: 'Closed according to SF Public Works.', until: T.addDays(today, 10), closed: [[today, T.addDays(today, 10)]], open: true });
    else if (row.hours) { checkHours(r, row.hours); if (r.notice) checkNotice(r, null); } else problem(r, '官网不再写明开放时间');
  }
  async function addPits() {
    for (const row of pits || []) {
      const id = row.id || 'pit-' + row.key.replace(/[^a-z0-9]+/g, '-');
      if (by(id) || row.ignored) continue;
      const m = row.key.match(/^([a-z0-9 ]+) and ([a-z0-9 ]+)$/), street = s => s.replace(/\b[a-z]/g, c => c.toUpperCase()) + ' Street', cross = m && [street(m[1]), street(m[2])];
      const hit = cross && row.hours ? await crossing(cross[0], cross[1]).catch(() => null) : null;
      if (!inCity(hit)) { review.push({ id, name: row.name, kind: 'new', what: '公共厕所列表新增了“' + row.name + '”，但' + (row.hours ? '位置' : '开放时间') + '无法确认，没有自动加入', url: S.URLS.pitStop }); continue; }
      const fresh = { id, type: 'restroom', name: 'Pit Stop · ' + cross.map(x => x.replace(/ Street$/, '')).join(' & '), area: row.area, address: '', cross, phone: '311', access: 'public', hours: row.hours, noteKey: 'pitStop', sources: [{ name: 'SF Public Works · Pit Stop', url: S.URLS.pitStop }], lat: hit.lat, lng: hit.lng, checked: today };
      update(fresh, 'added', '（无）', hoursZh(row.hours), () => { all.push(fresh); });
    }
  }

  /* 4. Winter and bad-weather shelter: rebuilt from the city's own tables. - */
  async function rebuild(prefix, wanted, title) {
    const old = all.filter(r => r.id.startsWith(prefix));
    for (const w of wanted) {
      const was = by(w.id), street = w.street, hit = street ? await place(street, null) : null; delete w.street;
      if (!hit && street) { review.push({ id: w.id, name: w.name, kind: 'new', what: '地址“' + street + '”在市政府地址库里查不到，没有自动加入', url: w.sources[0].url }); continue; }
      const next = Object.assign({}, w, hit || {}, { checked: today }), core = r => JSON.stringify([r.name, r.address, r.active, r.dated, r.hours, r.en, r.url]);
      if (was && core(was) === core(next)) { read.add(w.id); if (!was.auto) was.auto = w.auto; continue; }
      update(next, was ? 'shelter' : 'added', was ? was.en.note : '（无）', next.zh.note, () => { const i = all.findIndex(r => r.id === w.id); if (i >= 0) all[i] = next; else all.push(next); });
    }
    old.filter(r => !wanted.some(w => w.id === r.id)).forEach(r => update(r, 'removed', r.zh.note, title + '已结束，已撤下', x => { x.gone = true; }));
  }
  const winterPage = await reader.page(S.URLS.winter), winterNow = all.filter(r => r.id.startsWith('winter-') && r.active[1] >= today);
  if (!winterPage.ok) unread.set(S.URLS.winter, winterPage.why);
  else try { await rebuild('winter-', S.winterShelters(winterPage.page, today).map(w => Object.assign(w, { sources: [{ name: 'SF · Interfaith Winter Shelter', url: S.URLS.winter }] })), '冬季收容'); } catch (e) { if (!(e instanceof T.NotFound)) throw e; winterNow.forEach(r => problem(r, e.message)); }
  const hsh = await reader.page(S.URLS.hsh);
  if (!hsh.ok) unread.set(S.URLS.hsh, hsh.why);
  else {
    const link = S.weatherLink(hsh.page, today), detail = link && link.url ? await reader.page(link.url) : null;
    const src = link && [{ name: 'SF · ' + link.title, url: link.url || S.URLS.hsh }];
    const listed = detail && detail.ok ? S.weatherShelters(detail.page, today, link.kind) : [], over = listed.length > 0 && listed.every(x => x.active[1] < today);
    let sites = listed.filter(x => x.active[1] >= today).map(x => Object.assign(x, { sources: src }));
    if (link && !sites.length && !over) { // An activation is on, but its page could not be read as a list: point to it.
      const was = by('weather-notice'), until = link.until || (was && was.active[1] > today ? was.active[1] : T.addDays(today, 3)), k = link.kind;
      sites = [{ id: 'weather-notice', auto: 'weather', type: 'shelter', name: 'City weather shelters', address: '', phone: '311', access: 'weather', active: [today, until], url: src[0].url, urlKey: 'officialList', sources: src, en: { note: 'The city has opened extra shelter for ' + k[0] + '. See the official list or call 311.' }, es: { note: 'La ciudad abrió refugios adicionales por ' + k[1] + '. Vea la lista oficial o llame al 311.' }, zh: { note: '市政府因' + k[2] + '加开了收容点。请查看官方列表或拨打 311。' } }];
      if (was) sites[0].active[0] = was.active[0];
      review.push({ id: 'weather-notice', name: link.title, kind: 'list', what: '市政府启动了天气收容，但页面读不成地点列表，网站先放了官方链接', url: src[0].url });
    }
    await rebuild('weather-', sites, '天气临时收容');
  }

  /* 5. Everything else, place by place. ------------------------------------ */
  await Promise.all(all.filter(r => !/^(winter|weather)-/.test(r.id)).map(r => guard(r, async () => {
    if (cityOwned(r)) return checkCityFood(r);
    if (mainUrl(r) === S.URLS.pitStop) return checkPit(r);
    if (r.id === 'line-foodbank') {
      const c = await reader.page(S.URLS.foodContent); if (!c.ok) { unread.set(S.URLS.foodContent, c.why); return; }
      read.add(r.id);
      if (!c.page.hasPhone(r.phone)) problem(r, '官网上找不到电话 ' + C.formatPhone(r.phone));
      [[/valid picture ID/i, '带照片证件'], [/1 piece of mail dated within 3 months/i, '3 个月内的信件'], [/No income verification/i, '无需收入证明'], [/regardless of immigration status/i, '不查移民身份']].forEach(([re, what]) => { if (!c.page.has(re)) problem(r, 'Food Bank 登记规则可能变了，找不到“' + what + '”', 'note'); });
      return;
    }
    const pages = await pagesOf(r), first = pages[0];
    if (!first.ok) { if (first.gone) { read.add(r.id); problem(r, '官网页面不见了（' + first.why + '）', 'gone'); } return; }
    if (S.LOCATION_IDS.has(r.id)) {
      const f = S.cityLocation(first.page), title = first.page.city.title, known = state.titles[r.id];
      read.add(r.id);
      if (known && known !== title) { problem(r, '官网页面标题从“' + known + '”变成“' + title + '”，可能换了机构，没有自动更新', 'note'); return; }
      state.titles[r.id] = title;
      if (f.hours && r.hours) checkHours(r, f.hours); else if (r.hours) problem(r, '官网不再写明开放时间');
      await checkAddress(r, f.address);
      const mine = f.phones.find(x => x.n === r.phone), official = mine || f.phones[0];
      if (r.phone && !mine) checkPhone(r, first.page, () => { if (!official) throw new T.NotFound('电话'); return official.n; });
      if (!r.phone && r.address && official && validPhone(official.n)) update(r, 'phone', '（未公布）', C.formatPhone(official.n), x => { x.phone = official.n; }, true);
      if (mine && (mine.ext || '') !== (r.ext || '')) update(r, 'phone', C.formatPhone(r.phone) + ' ×' + (r.ext || '无'), C.formatPhone(r.phone) + ' ×' + (mine.ext || '无'), x => { if (mine.ext) x.ext = mine.ext; else delete x.ext; }, true);
      (r.phones || []).forEach(x => { if (!first.page.hasPhone(x[0])) problem(r, '官网上找不到电话 ' + C.formatPhone(x[0])); });
      const was = state.prints[r.id];
      if (was !== undefined && was !== f.print && f.unknown.length) problem(r, '官网新增了说明：“' + f.unknown.join(' ').slice(0, 200) + '”', 'note'); else state.prints[r.id] = f.print || '';
      if (r.address) checkNotice(r, S.cityNotice(first.page, today));
      return;
    }
    const rule = S.RULES[r.id];
    if (!rule) { notes.push(r.id + ' 没有核对规则'); return; }
    const f = rule(pages.map(p => (p.ok ? p.page : null)).concat(null, null).map(p => p || new T.Page('', [])), { food: () => { if (!cityRows) throw new T.NotFound('市政府免费食物列表'); return cityRows; } });
    if (r.id === 'st-anthony' && !cityRows) return; // Its end times come from the city list.
    read.add(r.id);
    if (f.hours) await guard(r, async () => checkHours(r, f.hours()));
    if (f.phone && f.phone[0].lines.length) checkPhone(r, f.phone[0], () => f.phone[0].phone(f.phone[1], f.phone[2]));
    if (f.phones && f.phones.lines.length) (r.phones || []).forEach(x => { if (!f.phones.hasPhone(x[0])) problem(r, '官网上找不到电话 ' + C.formatPhone(x[0])); });
    if (f.address && f.address.lines.length && r.address && !f.address.hasAddress(r.address)) problem(r, '官网上找不到地址 ' + r.address.split(',')[0]);
    (f.says || []).forEach(([p, re]) => { if (p.lines.length && !p.has(re)) problem(r, '说明文字可能过时，官网上找不到：' + re.source.replace(/\\/g, ''), 'note'); });
    if (f.closures && f.closures.lines.length) checkNotice(r, f.closures.closures(today)); else if (r.notice && r.notice.until < today) checkNotice(r, null);
  })));
  await addCityFood(); await addPits();
  // A closing notice that has run out goes away even when its page cannot be read.
  all.forEach(r => { if (r.notice && r.notice.until < today && !updates.some(u => u.id === r.id && u.field === 'notice')) checkNotice(r, null); });

  // So does a weather shelter whose last day has passed.
  all.filter(r => r.id.startsWith('weather-') && r.active[1] < today && !updates.some(u => u.id === r.id)).forEach(r => update(r, 'removed', r.zh.note, '天气临时收容已结束，已撤下', x => { x.gone = true; }));

  /* 6. Brakes --------------------------------------------------------------- */
  const curated = all.length, big = updates.filter(u => u.big), limit = Math.max(10, Math.ceil(curated * 0.1));
  let held = [];
  if (big.length > limit && !force) { held = big; review.unshift({ id: 'mass-change', name: '一次变化太多', kind: 'mass', what: '有 ' + big.length + ' 处电话、地址或时间同时变化，超过上限 ' + limit + '，很可能是读取出错，所以没有发布：' + big.slice(0, 12).map(u => u.name + '（' + u.to + '）').join('；'), url: 'https://sf-vulnerable-hub.vercel.app' }); }
  const broken = trouble.size > Math.max(12, curated * 0.3);
  if (broken) review.unshift({ id: 'mass-trouble', name: '大量资料对不上', kind: 'mass', what: '有 ' + trouble.size + ' 个地点对不上，很可能是工具或官网结构出了问题，网站上没有加提示', url: 'https://sf-vulnerable-hub.vercel.app' });

  /* 7. Apply ------------------------------------------------------------------ */
  const changes = updates.filter(u => !held.includes(u)), flags = [];
  changes.forEach(u => u.apply(by(u.id) || {}));
  all.forEach(r => {
    if (trouble.has(r.id) && !broken) { if (!r.unconfirmed) { r.unconfirmed = today; flags.push(r.id); } } else if (read.has(r.id) && !trouble.has(r.id)) { r.checked = today; if (r.unconfirmed) { delete r.unconfirmed; flags.push(r.id); } }
  });
  // One item per website, worded without a day count, so a long outage is one message and not one every day.
  const silent = new Map(); all.filter(r => !r.gone && !read.has(r.id) && r.checked && daysBetween(r.checked, today) > ASK_AFTER).forEach(r => { const h = new URL(mainUrl(r)).host.replace(/^www\./, ''); silent.set(h, (silent.get(h) || []).concat(r)); });
  silent.forEach((list, host) => review.push({ id: 'unread-' + host.replace(/[^a-z0-9]+/g, '-'), name: host, kind: 'unread', what: list.length + ' 个地点超过 ' + ASK_AFTER + ' 天没有核对成功，最后一次是 ' + list.map(r => r.checked).sort()[0] + '：' + list.map(r => r.name).slice(0, 8).join('、') + (list.length > 8 ? ' 等' : ''), url: mainUrl(list[0]) }));
  data.resources = all.filter(r => !r.gone);
  Object.keys(state.todo).forEach(id => { const r = data.resources.find(x => x.id === id); if (r) review.push({ id, name: r.name, kind: 'translate', what: state.todo[id], url: mainUrl(r) }); else delete state.todo[id]; });
  [state.prints, state.titles].forEach(list => Object.keys(list).forEach(id => { if (!data.resources.some(r => r.id === id)) delete list[id]; }));
  const last = state.published || input.data.checked, enough = read.size >= curated * 0.5;
  if (enough) data.checked = today;
  if (changes.some(u => u.field !== 'notice') || !data.updated) data.updated = today;
  // The text-only pages list what is running on the day they are built, so they are rebuilt when that list turns over.
  const listed = date => data.resources.filter(r => C.isActive(r, date)).map(r => r.id).join(), turned = enough && listed(today) !== listed(input.data.checked);
  // GitHub switches a daily job off after 60 days without a commit, so a quiet week still gets one.
  const publish = changes.length > 0 || flags.length > 0 || turned || daysBetween(last, today) >= KEEP_ALIVE;
  if (publish) state.published = today;
  return {
    data, foodbank, state, changes: changes.map(({ apply, big: _, ...u }) => u), held: held.map(u => u.id), flags, review, notes,
    unread: [...unread].map(([url, why]) => ({ url, why })), confirmed: read.size - trouble.size, total: curated, publish
  };
}
module.exports = { run, sameHours, tidyHours, validHours, validPhone };
