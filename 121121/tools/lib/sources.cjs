'use strict';
// What each official page says about each place, and how to read it.
// Every rule returns only facts found on the page. A missing fact raises NotFound, which keeps the
// published value and marks the place as "not confirmed" instead of guessing.
const T = require('./text.cjs');
const { NotFound, Page } = T;

const AGENT = 'Mozilla/5.0 (compatible; sf-neighbor-directory/2.0; +https://sf-vulnerable-hub.vercel.app)';
const URLS = {
  foodConfig: 'https://foodlocator.sfmfoodbank.org/js/config.js',
  foodContent: 'https://foodlocator.sfmfoodbank.org/data/content.json',
  cityFood: 'https://www.sfhsa.org/services/food/free-food-locations',
  pitStop: 'https://sfpublicworks.org/pitstop',
  winter: 'https://www.sf.gov/interfaith-winter-shelter',
  hsh: 'https://www.sf.gov/departments--homelessness-and-supportive-housing'
};

/* Reading pages ----------------------------------------------------------
   One request at a time per site with a pause between, different sites in parallel. A site that answers with a
   bot check does not want to be read from here: it is left alone for the rest of the run, never worked around. */
function makeReader(options) {
  const o = Object.assign({ fetch: globalThis.fetch, pause: Number(process.env.SF_TEST_PAUSE || 300), timeout: 20000, retryWait: 3000 }, options);
  const cache = new Map(), lanes = new Map(), walls = new Map(), wait = ms => new Promise(r => setTimeout(r, ms));
  async function once(url) {
    const res = await o.fetch(url, { headers: { 'User-Agent': AGENT, Accept: 'text/html,application/json;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-US,en' }, redirect: 'follow', signal: AbortSignal.timeout(o.timeout) });
    const body = await res.text(), title = (body.match(/<title[^>]*>([^<]*)/i) || [])[1] || '';
    if (res.status === 404 || res.status === 410) return { ok: false, gone: true, why: 'HTTP ' + res.status };
    // Amazon's bot check answers 202 with a script instead of the page; others show a page with a telling title.
    if (res.status === 202 || (res.headers && res.headers.get('x-amzn-waf-action')) || /just a moment|attention required|verify you are human|access denied|request blocked/i.test(title)) return { ok: false, wall: true, why: '网站要求人工验证（HTTP ' + res.status + '）' };
    if (!res.ok) return { ok: false, why: 'HTTP ' + res.status, again: res.status >= 500 };
    return { ok: true, body };
  }
  function read(url) {
    if (!cache.has(url)) {
      const host = new URL(url).host, before = lanes.get(host) || Promise.resolve();
      const job = before.then(async () => {
        if (walls.has(host)) return walls.get(host);
        let r;
        for (let i = 0; i < 2; i++) {
          try { r = await once(url); } catch (e) { r = { ok: false, why: e.name === 'TimeoutError' ? '超时' : '连接失败', again: true }; }
          if (r.wall) { walls.set(host, r); return r; }
          if (!r.again) break;
          if (i === 0 && o.retryWait) await wait(o.retryWait);
        }
        if (o.pause) await wait(o.pause);
        return r;
      });
      lanes.set(host, job.catch(() => {}));
      cache.set(url, job);
    }
    return cache.get(url);
  }
  async function page(url) {
    const r = await read(url);
    if (!r.ok) return Object.assign({ url }, r);
    if (!r.page) { try { r.page = toPage(url, r.body); } catch (_) { r.page = new Page(url, []); } }
    // Asked every time: several places may share this page, and none of them may take an empty page for news.
    return r.page.lines.length < 8 ? { url, ok: false, why: '页面几乎是空的' } : { url, ok: true, page: r.page };
  }
  return { read, page };
}
function toPage(url, body) {
  let page;
  if (/^https:\/\/(www\.)?sf\.gov\//.test(url)) {
    const m = body.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    const city = m ? JSON.parse(m[1]).props.pageProps.page : null;
    page = city ? new Page(url, cityLines(city), city) : new Page(url, []);
  } else page = new Page(url, /^\s*[{[]/.test(body) ? T.htmlToLines(JSON.stringify(JSON.parse(body)).replace(/\\n|\\r/g, ' ')) : T.htmlToLines(body));
  page.html = body;
  return page;
}
/* sf.gov pages carry their content as data; collect the readable text in order. */
const NOT_TEXT = /^(meta|id|uuid|type|image|logo|main_image|background_header_image|agency_.*|partner_agencies|primary_agency|related.*|topics|tags|people|theme|translation_key|human_translations_confirmed|print_version|url|full_url|file|alt|alt_text|drupal_.*|services|highlights|quicklinks|part_of|link|embed.*|image_.*|created_at|good_for_community|redirect_url)$/;
function cityLines(node) {
  const out = [];
  (function walk(v) {
    if (typeof v === 'string') { if (v.trim()) out.push(...T.htmlToLines(/</.test(v) ? v : v.replace(/\r?\n/g, '<br>'))); } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.keys(v).forEach(k => { if (!NOT_TEXT.test(k)) walk(v[k]); });
  })(node);
  return out;
}

/* City location records --------------------------------------------------- */
const WEEK = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const IGNORED_NOTE = /^(closed (on|during) san francisco city holidays?\.?|if you need urgent care|1st & 3rd thursday of the month:|closed: 11:30 am to 3:30 pm for training|drop-in (services|hours)|by appointment|this access point is open (monday through thursday for drop-in|friday by appointment))/i;
function cityLocation(page) {
  const c = page.city && page.city.contact && page.city.contact[0] && page.city.contact[0].value;
  if (!c) throw new NotFound('联系方式栏');
  const facts = { phones: [] }, a = c.address && c.address[0] && c.address[0].value;
  (c.phone || []).map(p => p.value).filter(p => p && p.phone_number && !/fax/i.test(p.owner || '')).forEach(p => {
    const ext = (String(p.extension || '') + ' ' + String(p.details || '')).match(/(?:^\s*|ext(?:ension)?[:.\s]*)(\d{2,5})\b/i);
    T.phonesIn(p.phone_number).forEach(n => facts.phones.push({ n, ext: ext ? ext[1] : null }));
  });
  if (a) {
    facts.address = T.tidy(a.line1 + ', ' + (a.city || 'San Francisco') + ', ' + (a.state || 'CA') + ' ' + a.zip);
    const notes = T.htmlToLines(a.location_notes || ''), h = a.hours || {}, day = {};
    WEEK.forEach((name, d) => { const w = h[name]; if (w && w.open && w.closed) day[d] = [[w.open.slice(0, 5), w.closed.slice(0, 5)]]; });
    WEEK.forEach((name, d) => { if (day[d]) (h[name].break_hours || []).forEach(b => { const one = { [d]: day[d] }; cut(one, [String(b.value.break_from).slice(0, 5), String(b.value.break_to).slice(0, 5)]); day[d] = one[d]; }); });
    const unknown = [];
    for (let i = 0; i < notes.length; i++) {
      const line = notes[i], next = notes[i + 1] || '', r = T.rangesIn(line);
      if (IGNORED_NOTE.test(line)) continue;
      if (/^daily:$/i.test(line) && /^closed/i.test(next)) { cut(day, T.rangesIn(next)[0]); i++; continue; }
      if (/^closed (every ?day|daily)/i.test(line) && r.length) { cut(day, r[0]); continue; }
      const only = /^\S+:$/.test(line) && T.daysIn(line);
      if (only && T.rangesIn(next).length) { [...only].forEach(d => { day[d] = T.rangesIn(next); }); i++; continue; }
      unknown.push(line);
    }
    const hours = []; Object.keys(day).forEach(d => day[d].forEach(w => hours.push([d, w[0], w[1]])));
    facts.hours = hours.length ? hours : null; facts.print = notes.join(' / '); facts.unknown = unknown;
  }
  return facts;
}
function cut(day, gap) { // Take a lunch break out of every open window.
  if (!gap) return;
  Object.keys(day).forEach(d => { day[d] = day[d].flatMap(([o, c]) => (gap[0] > o && gap[1] < c ? [[o, gap[0]], [gap[1], c]] : gap[0] <= o && gap[1] > o && gap[1] < c ? [[gap[1], c]] : gap[0] > o && gap[0] < c ? [[o, gap[0]]] : [[o, c]])); });
}
function cityNotice(page, today) {
  const alerts = (page.city && page.city.alert) || [];
  for (const x of alerts) {
    const v = x.value || {}, text = T.htmlToLines((v.title ? v.title + '. ' : '') + (v.description || '')).join(' ').slice(0, 300);
    if (!text || (v.expiration_date && v.expiration_date < today) || (v.start_date && v.start_date > today)) continue;
    const c = T.closures([text], today);
    const until = v.expiration_date || (c && c.closed[c.closed.length - 1][1]) || T.addDays(today, 14);
    return Object.assign({ text, until, open: !v.expiration_date && !c }, c ? { closed: c.closed } : {});
  }
  return null;
}

/* The city's list of free food places ------------------------------------ */
const CITY_FOOD_IDS = {
  'apa-family-support-services-chinatown-groceries': 'city-apa-grant', 'apa-family-support-services-visitacion-valley-groceries': 'city-apa-raymond', 'apa-family-support-services-visitacion-valley-groceries-0': 'city-apa-sunnydale',
  'bayanihan-equity-center-soma-groceries': 'city-bayanihan', 'booker-t-washington-western-addition-groceries': 'city-btw', 'booker-t-washington-western-addition-meals': 'btw-meals', 'chinatown-ymca-groceries': 'city-ymca', 'chinatown-ymca-meals': 'ymca-meals',
  'chinatown-ymca-meals-seniors-people-disabilities': 'ymca-senior-meals', 'curry-senior-center-tenderloin-groceries': 'city-curry', 'district-10-community-market-bayview-groceries': 'city-district10', 'farming-hope-refettorio-san-francisco-civic-center-groceries': 'city-refettorio',
  'farming-hope-refettorio-san-francisco-civic-center-meals': 'refettorio-meals', 'mission-action-casa-colibri-excelsior-groceries': 'city-colibri', 'mission-action-little-market-mission-groceries': 'city-little-market', 'self-help-elderly-excelsior-groceries': 'city-selfhelp-excelsior',
  'self-help-elderly-sunset-groceries': 'city-selfhelp-sunset', 'richmond-neighborhood-center-groceries': 'city-richmond',
  // These three have their own, more detailed provider pages.
  'glide-foundation-tenderloin-meals': 'glide', 'mother-browns-dining-room-bayview-meals': 'mother-brown', 'st-anthonys-dining-room-tenderloin-meals': 'st-anthony'
};
const PROVIDER_PAGE = new Set(['glide', 'mother-brown', 'st-anthony']);
function cityFoodList(html) {
  const clean = s => T.htmlToLines(s.replace(/<span class="usa-sr-only">[^<]*<\/span>/g, '')).join(' ');
  const rows = html.split('<li class="usa-card__container item-list">').slice(1).map(part => {
    const x = part.split('</li>')[0];
    const field = name => { const m = x.match(new RegExp('views-field-' + name + '\\b[^>]*>([\\s\\S]*?)(?=<div class="views-field |$)')); return m ? m[1] : ''; };
    const slug = (x.match(/\/free-food-locations\/([a-z0-9-]+)"/) || [])[1];
    const note = clean(field('field-note')), comment = [...x.matchAll(/office-hours__item-comments">([^<]*)</g)].map(m => clean(m[1])).join('; ');
    const often = /every other week/i.test(comment) ? 'alt' : /1st and 3rd/i.test(comment) ? [1, 3] : /2nd and 4th/i.test(comment) ? [2, 4] : null;
    const hours = T.schedule(clean(field('field-hours'))).map(w => [w.days, w.open, w.close].concat(often ? [null, often] : []));
    return { slug, id: CITY_FOOD_IDS[slug] || (slug ? 'city-' + slug.slice(0, 48) : null), title: clean(field('title')), address: clean(field('nothing-1')), hours, note, comment };
  }).filter(r => r.slug && r.address);
  if (rows.length < 15) throw new NotFound('市政府免费食物列表（只读到 ' + rows.length + ' 条）');
  return rows;
}
/* Turns the city's short eligibility sentences into three languages; anything unusual is shown as published. */
function eligibility(note, comment) {
  const raw = note.replace(/^.*?Eligibility:\s*/i, '').replace(/\s+/g, ' ').trim();
  const often = /every other week/i.test(comment) ? [' Every other week.', ' Cada dos semanas.', '隔周。'] : /1st and 3rd/i.test(comment) ? [' 1st and 3rd week of the month.', ' 1.ª y 3.ª semana del mes.', '每月第 1、3 周。'] : comment ? [' ' + comment + '.', ' ' + comment + '.', comment + '。'] : ['', '', ''];
  const done = (en, es, zh, access) => ({ en: en + often[0], es: es + often[1], zh: zh + often[2], access: access || 'limited', exact: true });
  let m;
  if ((m = raw.match(/^([A-Z][\w ,'-]+?) residents,? referred by partner organizations\.?$/i))) return done(m[1] + ' residents, with a referral from a partner organization.', 'Residentes de ' + m[1].replace(/ and /g, ' y ') + ', con referencia de una organización asociada.', '限 ' + m[1].replace(/ and /g, '、') + ' 居民，并需由合作机构转介。', 'referral');
  if (!raw) return done('The city list does not state eligibility; call first.', 'La ciudad no indica requisitos; llame antes.', '市政府列表未写明资格，请先致电。');
  if (/^all are welcome\.?$/i.test(raw)) return done('All are welcome.', 'Todos bienvenidos.', '所有人可来。', 'allwelcome');
  if (/^referred by partner organizations\.?$/i.test(raw)) return done('Referral from a partner organization is required.', 'Requiere referencia de una organización asociada.', '需由合作机构转介。', 'referral');
  if ((m = raw.match(/^proof of address (?:in )?(94\d{3})$/i))) return done('Proof of address in ' + m[1] + '.', 'Comprobante de domicilio en ' + m[1] + '.', '需邮编 ' + m[1] + ' 的地址证明。');
  if ((m = raw.match(/^residents? of (94\d{3}(?:(?:,| or|, or) 94\d{3})*),?( (?:families )?with children 0-17 years old)?$/i))) {
    const z = m[1].match(/94\d{3}/g), kids = !!m[2];
    return done('Residents of ' + z.join(' or ') + (kids ? ' with children 0–17' : '') + '.', 'Residentes de ' + z.join(' o ') + (kids ? ' con niños de 0 a 17' : '') + '.', '限邮编 ' + z.join(' 或 ') + (kids ? '、有 0–17 岁子女的居民。' : ' 的居民。'));
  }
  return { en: raw + (/[.!]$/.test(raw) ? '' : '.') + often[0], es: 'Requisitos (en inglés): ' + raw + '.' + often[1], zh: '资格要求（官网英文原文）：' + raw + '。' + often[2], access: /referr/i.test(raw) ? 'referral' : 'limited', exact: false };
}

/* Public restrooms ------------------------------------------------------- */
const PIT_IDS = { 'market and castro': 'pit-market-castro', 'grove and larkin': 'pit-grove-larkin', 'embarcadero plaza': 'pit-embarcadero', 'hallidie plaza': 'pit-hallidie', 'u.n. plaza': 'pit-un-plaza', '16th and mission': 'pit-16-mission', '24th and mission': 'pit-24-mission', 'franklin square park': 'pit-franklin-sq', '344 14th st': 'pit-14th', 'judah and la playa': 'pit-judah', 'victoria manalo draves park': 'pit-draves', 'turk and hyde': 'pit-turk-hyde', 'eddy and larkin': 'pit-eddy-larkin', 'myrtle and larkin': 'pit-myrtle-larkin', 'eddy and jones': 'pit-eddy-jones' };
const PIT_IGNORED = /^great highway near beach chalet$/; // Listed without hours; it was closed for repairs in November 2026.
function pitStops(page) {
  const from = page.indexOf(/^MAP$/), to = page.indexOf(/THE PIT STOP STORY/i), rows = [];
  let area = '';
  page.lines.slice(from + 1, to).forEach(line => {
    const open24 = /open 24 hours|24\/7/i.test(line), r = T.rangesIn(line), shut = /\bclosed\b|out of service/i.test(line);
    const name = line.replace(/\([^)]*\)/g, ' ').split(/ -|-(?= )/)[0].replace(/\s+/g, ' ').trim();
    if (!open24 && !r.length && !shut && !/\d|streets?\b|plaza|park|highway/i.test(line)) { area = name; return; }
    const key = name.toLowerCase().replace(/ streets?$/, '').replace(/ in the parking lot.*$/, '').replace(/ st\.$/, ' st').trim();
    rows.push({ key, id: PIT_IDS[key] || null, name, area, shut, hours: shut ? null : open24 ? [['0123456', '00:00', '24:00']] : r.length ? [['0123456', r[0][0], r[0][1]]] : null, ignored: PIT_IGNORED.test(key) });
  });
  if (rows.length < 10) throw new NotFound('公共厕所列表（只读到 ' + rows.length + ' 条）');
  return rows;
}

/* Winter shelter table ----------------------------------------------------- */
const D3 = { en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], es: ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'] };
function spanText([a, b], lang) {
  const [ya, ma, da] = a.split('-').map(Number), [yb, mb, db] = b.split('-').map(Number), M = D3[lang];
  if (lang === 'zh') return ya + ' 年 ' + ma + ' 月 ' + da + ' 日至 ' + (yb !== ya ? yb + ' 年 ' : '') + (yb !== ya || mb !== ma ? mb + ' 月 ' : '') + db + ' 日';
  if (lang === 'es') return ma === mb && ya === yb ? da + ' – ' + db + ' ' + M[mb - 1] + ' ' + yb : da + ' ' + M[ma - 1] + (ya !== yb ? ' ' + ya : '') + ' – ' + db + ' ' + M[mb - 1] + ' ' + yb;
  return M[ma - 1] + ' ' + da + (ya !== yb ? ', ' + ya : '') + ' – ' + M[mb - 1] + ' ' + db + ', ' + yb;
}
function winterShelters(page, today) {
  const table = ((page.city && page.city.content) || []).filter(b => b.type === 'table')[0];
  if (!table) throw new NotFound('冬季收容日期表');
  const need = [[/Self-referrals are accepted/i, '可自行前往'], [/first-come, first-served/i, '先到先得'], [/ages 18 and older/i, '18 岁以上'], [/Doors open: 6 pm/i, '18:00 开门'], [/Dinner served: 7 pm/i, '19:00 晚餐'], [/Shelter closes: 7 am/i, '7:00 关门'], [/Dinner and breakfast are provided/i, '提供早餐']];
  const miss = need.filter(([re]) => !page.has(re)); if (miss.length) throw new NotFound('冬季收容规则：' + miss.map(x => x[1]).join('、'));
  const rows = table.value.table.rows.map(r => r.values.map(v => T.htmlToLines(String(v)))).map(([when, where, beds]) => {
    const span = T.dateSpans((when || []).join(' '), today)[0], n = ((beds || []).join(' ').match(/\d+/) || [])[0];
    return span && where && where.length > 1 ? { span, name: where[0], street: where[1].split('@')[0].trim().replace(/\.$/, ''), beds: n } : null;
  });
  if (!rows.length || rows.some(r => !r)) throw new NotFound('冬季收容日期表的格式');
  return rows.map((r, i) => ({
    id: 'winter-' + (i + 1), auto: 'winter', type: 'shelter', name: 'Interfaith Winter Shelter · ' + r.name.replace(/'/g, '’'), street: r.street, phone: '311', access: 'seasonal', active: r.span, hours: [['0123456', '18:00', '07:00', 'overnight']],
    en: { note: spanText(r.span, 'en') + '. ' + (r.beds ? r.beds + ' beds. ' : '') + 'Adults 18+, self-referral, first come, first served. Doors 6 pm, dinner 7 pm, breakfast provided.' },
    es: { note: spanText(r.span, 'es') + '. ' + (r.beds ? r.beds + ' camas. ' : '') + 'Adultos 18+, sin referencia, por orden de llegada. Abre 6 pm, cena 7 pm, incluye desayuno.' },
    zh: { note: spanText(r.span, 'zh') + (r.beds ? '，' + r.beds + ' 个床位' : '') + '。18 岁以上成人可自行前往，先到先得。18:00 开门，19:00 晚餐，提供早餐。' }
  }));
}

/* Extra shelter the city opens in bad weather -------------------------------- */
function weatherLink(hsh, today) { // Finds the current activation, if any, in the department's alert.
  for (const x of (hsh.city && hsh.city.alert) || []) {
    const v = x.value || {}, words = (v.title || '') + ' ' + (v.description || '');
    if (!/weather|cold|heat|storm|smoke|air quality|inclement/i.test(words) || (v.expiration_date && v.expiration_date < today)) continue;
    const href = (words.match(/href="(\/[a-z0-9-]+\/?)"/i) || [])[1];
    const kind = /heat|hot /i.test(words) ? ['hot weather', 'calor', '高温'] : /smoke|air quality/i.test(words) ? ['smoke or bad air', 'humo o mala calidad del aire', '烟雾或空气污染'] : /cold|wet|rain/i.test(words) ? ['cold and wet weather', 'frío y lluvia', '低温雨天'] : ['bad weather', 'mal tiempo', '恶劣天气'];
    return { until: v.expiration_date || null, title: T.tidy(v.title || ''), url: href ? 'https://www.sf.gov' + href : null, kind };
  }
  return null;
}
function weatherShelters(page, today, kind) {
  const sites = []; let cur = null;
  page.lines.forEach((line, i) => {
    const next = page.lines.slice(i + 1, i + 3).join('\n');
    if (/^[^:]{3,80}:$/.test(line) && !/^(address|intake hours)/i.test(line) && /^(?:\([^\n]*\)\n)?Address:/i.test(next)) { cur = { name: line.slice(0, -1), dated: {}, note: '' }; sites.push(cur); return; }
    if (!cur) return;
    if (/^\(.*\)$/.test(line)) { cur.note = line.slice(1, -1); return; }
    if (/^address:/i.test(line)) { cur.street = line.replace(/^address:\s*/i, '').split('@')[0].trim().replace(/\.$/, ''); return; }
    const m = line.replace(/^intake hours:\s*/i, '').match(/^(\d{1,2}\/\d{1,2}\/20\d{2})\s*-?\s*(.+)$/);
    if (!m) { if (!/^intake hours/i.test(line)) cur = null; return; }
    const day = T.dateSpans(m[1], today)[0], r = T.rangesIn(m[2])[0];
    if (day) cur.dated[day[0]] = /24\/7|24 hours/i.test(m[2]) ? ['00:00', '24:00'] : /closed/i.test(m[2]) ? [] : r || null;
  });
  const good = sites.filter(s => s.street && Object.keys(s.dated).length && !Object.values(s.dated).includes(null));
  const meals = page.has(/two meals per day/i), bags = page.has(/up to two bags/i), animals = page.has(/service animals are welcome/i), walk = page.has(/self-referrals are accepted on a first-come, first-served basis/i);
  return good.map(s => {
    kind = kind || ['bad weather', 'mal tiempo', '恶劣天气'];
    const dates = Object.keys(s.dated).sort(), rest = !!s.note;
    const list = (parts, gap) => parts.filter(Boolean).join(gap === undefined ? ' ' : gap), last = dates[dates.length - 1], until = lang => spanText([last, last], lang).split(' – ')[1];
    return {
      id: 'weather-' + s.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40), auto: 'weather', type: 'shelter', name: s.name.replace(/'/g, '’') + (rest ? ' · Daytime respite' : ' · Weather shelter'), street: s.street, phone: '311', access: 'weather', active: [dates[0], dates[dates.length - 1]], dated: s.dated,
      en: { note: list(['Extra city shelter for ' + kind[0] + ', through ' + until('en') + '.', walk && 'Walk in, first come, first served; no waitlist.', rest ? s.note.replace(/[.\s]*$/, '.') : meals && 'Two meals a day.', !rest && bags && 'Up to two bags.', !rest && animals && 'Service animals welcome.', 'Times are intake hours.']) },
      es: { note: list(['Refugio adicional de la ciudad por ' + kind[1] + ', hasta el ' + until('es') + '.', walk && 'Sin cita ni lista de espera, por orden de llegada.', rest ? 'Centro de día para descansar y comida caliente.' : meals && 'Dos comidas al día.', !rest && bags && 'Hasta dos bolsas.', !rest && animals && 'Se aceptan animales de servicio.', 'Son horas de ingreso.']) },
      zh: { note: list(['市政府因' + kind[2] + '加开的收容点，开放至 ' + last.replace(/^(\d+)-0?(\d+)-0?(\d+)$/, '$1 年 $2 月 $3 日') + '。', walk && '可直接前往，先到先得，无需排候补。', rest ? '日间休息中心，提供热午餐。' : meals && '每天两餐。', !rest && bags && '最多带两个包。', !rest && animals && '可带服务性动物。', '所列为接待时间。'], '') }
    };
  });
}

/* Places described on ordinary web pages ---------------------------------------
   Pages arrive in the order of the place's `sources`. `says` lists wording our notes rely on. */
const daily = (r, meal) => ['0123456', r[0], r[1], meal];
const named = (page, label, meal) => { const t = page.part(label, null, 1), r = T.rangesIn(t)[0], d = T.daysIn(t.slice(t.search(/\(/) >= 0 ? t.lastIndexOf('(') : 0)); if (!r || !d) throw new NotFound('时间：' + label.source); return [d, r[0], r[1], meal]; };
const table = (rows, meal) => rows.filter(x => !x.shut).map(x => [x.days, x.open, x.close].concat(meal ? [meal] : []));
const clock = (page, re) => { const m = page.text.match(re); if (!m) throw new NotFound('时间：' + re.source); return T.rangesIn(m[1] + ' - 11:59 pm')[0][0]; };
const ALL_DAY = [['0123456', '00:00', '24:00']];
const RULES = {
  glide: ([m, c]) => ({ hours: () => [daily(m.range(/Breakfast:/), 'breakfast'), daily(m.range(/Lunch:/), 'lunch'), daily(m.range(/Dinner:/), 'dinner')], phone: [c, /^GENERAL INQUIRIES/i, 3], address: m, closures: m,
    says: [[m, /no eligibility requirements/i], [m, /not required to complete an intake form/i], [m, /seniors, families and adults with disabilities each morning from 7:30 - 8:00 ?am/i], [m, /including Sat & Sun/i], [m, /Dinner:.*Mon - Sun/i]] }),
  'st-anthony': ([d, city], x) => ({ hours: () => {
    const row = x.food().find(r => r.id === 'st-anthony'), slot = o => { const w = row && row.hours.find(h => h[1] === o); if (!w) throw new NotFound('市政府列表中 ' + o + ' 开始的时段'); return w[2]; };
    const b = clock(d, /Breakfast service:.*starting at (\d{1,2}(?::\d{2})?\s*[ap]m)/i), g = clock(d, /hot meal service: to go, (\d{1,2}(?::\d{2})?\s*[ap]m)/i);
    return [daily([b, slot(b)], 'breakfast'), daily(d.range(/Lunch service:/, 1), 'lunch'), [T.daysIn(d.part(/Afternoon hot meal service:/i, null, 1).split(/[ap]m,/i)[1] || ''), g, slot(g), 'togo']];
  }, phone: [d, /Contact Us/, 2], address: d, closures: d, says: [[d, /Open 7 Days a Week/i], [d, /Breakfast service: dine-in or to go/i], [d, /Lunch service: dine-in/i], [d, /121 Golden Gate Avenue, 1st Floor/i]] }),
  'mother-brown': ([k]) => ({ hours: () => [named(k, /^Breakfast: /, 'breakfast'), named(k, /^Dinner: /, 'dinner'), named(k, /^Dinner on Weekends: /, 'dinner')], phone: [k, /Office Phone:/, 1], address: k, closures: k,
    says: [[k, /18 years old or older/i], [k, /dine-to-go/i], [k, /no program eligibility requirements or need for external paperwork or proof of income/i], [k, /only a general program intake application is required/i]] }),
  'martin-meals': ([p]) => ({ hours: () => table(p.schedule(/^Free Lunch Service/i, null, 2), 'lunch'), phone: [p, /^Contact Us/, 2], address: p, closures: p, says: [[p, /All are welcome/i]] }),
  'martin-showers': ([p]) => ({ hours: () => table(p.schedule(/^Showers$/i, null, 2), 'showers'), phone: [p, /^Contact Us/, 2], address: p, closures: p, says: [[p, /first-come, first-served/i]] }),
  dolores: ([m, city]) => ({ hours: () => [daily(m.range(/overnight shelter operates daily from/i, 1), 'overnight')], phone: [m, /Main Office:/, 1], address: m,
    says: [[m, /line-up beginning no earlier than 5:30 PM/i], [m, /Intake hours are 1:00 PM to 10:00 PM/i], [m, /first-come, first-served/i], [m, /Jazzie's Place/i], [city, /only Walk-Up \/ Self-referral Shelter/i]] }),
  'next-door': ([w]) => ({ phone: [w, /Call [\d ().-]+ to cancel/i, 1], address: w, says: [[w, /Next Door: 24 hours a day/i], [w, /Next Door: you can bring one fully assembled bike/i], [w, /Pets are permitted at all shelters/i], [w, /MSC South and Next Door:\s*Up to 2 medium/i], [w, /1 tent \(if rolled up\)/i]] }),
  'msc-south': ([w, own]) => ({ phone: [w, /Call [\d ().-]+ to cancel/i, 1], address: w, says: [[w, /MSC-South: 9:00 am to 10:00 pm/i], [w, /Pets are permitted at all shelters/i], [w, /MSC South and Next Door:\s*Up to 2 medium/i], [own, /597\D{0,3}7960/]] }),
  sanctuary: ([w, own]) => ({ phone: [w, /Call [\d ().-]+ to cancel/i, 1], address: w, says: [[w, /Sanctuary: 9:00 am to 10:00 pm/i], [w, /1 bag the size of a carry-on suitcase/i], [w, /Pets are permitted at all shelters/i], [own, /626\D{0,3}1210/]] }),
  'raphael-house': ([p]) => ({ phone: [p, /1065 Sutter Street/i, 3], address: p, says: [[p, /only receives referrals through the Family Coordinated Entry/i], [p, /not an emergency shelter/i], [p, /at least one child under the age of 18/i]] }),
  'family-stayover': ([f]) => ({ phone: [f, /shelter placement reservation/i, 3], says: [[f, /7 PM to 7 AM \(During School Operations\)/i], [f, /24 hours \/ 7 days a week \(During School Closures and Holidays\)/i], [f, /enrolled in San Francisco Unified School District/i]] }),
  'compass-uav': ([f]) => ({ phone: [f, /Compass Family Services UAV Program to inquire/i, 3], says: [[f, /14-Day Urgent Accommodation Voucher \(UAV\) for Families and Pregnant People/i], [f, /self-referral/i]] }),
  'svdp-uav': ([f]) => ({ phone: [f, /St\. Vincent de Paul UAV Program/i, 6], phones: f, says: [[f, /14-Day Emergency Placement/i], [f, /self-referral/i]] }),
  huckleberry: ([p]) => ({ phone: [p, /24-Hour Teen Hotline/i, 2], says: [[p, /ages 12 to 17/i]] }),
  'la-casa': ([d]) => ({ phone: [d, /24-Hour Adult Crisis Line:/i, 1], phones: d, says: [[d, /24-Hour Text Crisis Line: 415-200-3575/i]] }),
  'asian-womens-shelter': ([d]) => ({ phone: [d, /^Crisis Line:/i, 1], phones: d, says: [[d, /location of the shelter is not available to the public/i]] }),
  'hygiene-hub': ([p]) => ({ hours: () => table(p.schedule(/^Hours & Location/i, /Sign ups begin/i, 6)), phone: [p, /^Contact Us/i, 2], address: p, closures: p, says: [[p, /Sign ups begin at 6:00 ?am at St\. Boniface Church, 133 Golden Gate/i], [p, /private, single-occupancy/i], [p, /150 Golden Gate Avenue, 1st Floor/i]] }),
  'bayview-dropin': ([p]) => ({ hours: () => [daily(p.range(/^Showers: (?=\d)/i, 1), 'showers')], phone: [p, /Office Phone:/i, 1], address: p, closures: p,
    says: [[p, /^Showers: .*Last shower at 11:30 PM \(Daily\)/im], [p, /^Laundry: .*Last wash at 11:00 PM \(Daily\)/im], [p, /Client Lounge: 3:30 PM - 7:30 AM \(Daily\)/i], [p, /Doors close at midnight for walk-ins/i], [p, /Mail Service: 9:00 AM - 4:30 PM \(Monday - Friday\)/i], [p, /only a general program intake application is required/i]] }),
  mnrc: ([p]) => ({ phone: [p, /^Mission Neighborhood Resource Center/i, 7], address: p, says: [[p, /Hours vary by service/i]] }),
  'awp-dropin': ([p]) => ({ hours: () => { p.indexOf(/24\/7 Drop-In/i); return ALL_DAY; }, phone: [p, /24\/7 Drop-In/i, 3], address: p, says: [[p, /identify as a woman.*laundry, take a shower, or seek respite/i], [p, /Chairs are first come, first serve/i]] }),
  'sobering-center': ([p]) => ({ phone: [p, /contact our Sobering Center/i, 3], address: p, says: [[p, /Beds are first come, first serve/i]] }),
  'glide-walkin': ([p, w]) => ({ hours: () => table(p.schedule(/^General Service Hours/i, null, 2)), phone: [p, /contact the Walk-In Center/i, 1], address: p, closures: p, says: [[p, /Blanket Distribution Mon, Wed, Fri, at 4pm while supplies last/i], [p, /DMV ID Vouchers/i], [p, /Hygiene Kit Distribution/i], [w, /Glide offers Muni tokens/i]] }),
  'st-anthony-resource': ([p]) => ({ hours: () => table(p.schedule(/^Drop ins:/i, /Golden Gate/i, 3)), phone: [p, /^Hours & Location/i, 12], address: p, closures: p, says: [[p, /By appointment:\s*Wednesdays: 8:30 ?am - 12:00 ?pm/i], [p, /California ID/i], [p, /121 Golden Gate Avenue, 2nd Floor/i]] }),
  'st-anthony-clothing': ([p]) => ({ hours: () => table(p.schedule(/^Individual Service for Guests 18\+/i, /^Family Service/i, 3)), phone: [p, /^Contact Us/i, 2], address: p, closures: p, says: [[p, /All guests need an appointment/i], [p, /register in person.*first floor of 121 Golden Gate/i], [p, /121 Golden Gate Avenue, 2nd Floor/i]] }),
  'st-anthony-tech': ([p]) => ({ hours: () => table(p.schedule(/^Hours & Location/i, /Golden Gate/i, 6)), phone: [p, /^Contact Us/i, 2], address: p, closures: p, says: [[p, /computers/i], [p, /150 Golden Gate Avenue, 3rd Floor/i]] }),
  'st-anthony-clinic': ([p]) => ({ hours: () => { const day = {}; const rows = p.schedule(/^Hours & Location/i, /^Drop ins:/i, 6); rows.filter(r => !r.shut).forEach(r => [...r.days].forEach(d => { (day[d] = day[d] || []).push([r.open, r.close]); })); rows.filter(r => r.shut).forEach(r => cut(day, [r.open, r.close])); return Object.keys(day).flatMap(d => day[d].map(w => [d, w[0], w[1]])); },
    phone: [p, /^Hours & Location/i, 12], phones: p, address: p, closures: p, says: [[p, /Mon, Tue, Wed, Fri: 8:00 ?am - 12:00 ?pm\s*Monday & Thursday: 1:00 - 4:00 ?pm/i], [p, /150 Golden Gate Avenue, 2nd Floor/i]] }),
  'ap-aws': ([p]) => ({ hours: () => table(p.schedule(/^Hours: /i, null, 1)), phone: [p, /Call us:/i, 1], says: [[p, /voicemail after hours/i]] }),
  'line-911': ([p]) => ({ says: [[p, /911 is for police, fire, and medical emergencies/i]] }),
  'line-988': ([p]) => ({ says: [[p, /\b988\b/]] }),
  'line-311': ([p, m]) => ({ phones: m, says: [[p, /Call 311/i]] }),
  'line-211': ([p]) => ({ says: [[p, /\b(211|2-1-1)\b/]] }),
  'line-shelter': ([p]) => ({ phone: [p, /Call [\d ().-]+ to cancel/i, 1], says: [[p, /9:00 ?am (?:to|and) 5:00 ?pm,? Monday/i]] }),
  'line-woman-inc': ([p]) => ({ phone: [p, /Women, Inc/i, 1], says: [[p, /24\/7 support line/i]] }),
  'line-trafficking': ([p]) => ({ phone: [p, /trafficking hotline/i, 3], says: [] })
};
/* Extra phone checks for places whose hours come from the city's food list. */
const PHONE_SOURCE = {
  'city-bayanihan': ([, own]) => [own, /616 Minna|phone|contact/i, 6],
  'city-colibri': ([, own]) => [own, /Main Office:/i, 1],
  'city-little-market': ([, own]) => [own, /Main Office:/i, 1]
};
const LOCATION_IDS = new Set(['maria-x', 'tom-waddell', 'bhac', 'line-hsh', 'ap-ecs', 'ap-mission-action', 'ap-swords', 'ap-central-city', 'ap-bayview', 'ap-mission-family', 'ap-larkin', 'ap-lyric', 'ap-lgbt-center', 'ap-3rd-street', 'ap-safehouse', 'ap-riley']);

module.exports = { AGENT, URLS, RULES, PHONE_SOURCE, LOCATION_IDS, PROVIDER_PAGE, makeReader, toPage, cityLocation, cityNotice, cityFoodList, eligibility, pitStops, winterShelters, weatherLink, weatherShelters, spanText };
