'use strict';
// Reads official web pages: plain text lines, days, times, phone numbers and closing dates.

class NotFound extends Error {}

const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", rsquo: "'", lsquo: "'", ndash: '-', mdash: '-', ldquo: '"', rdquo: '"', hellip: '...' };
function decode(s) {
  return s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&([a-z]+);/gi, (m, n) => (n.toLowerCase() in ENTITIES ? ENTITIES[n.toLowerCase()] : m));
}
function tidy(s) {
  return decode(s).replace(/[\u200b-\u200f\u2060\ufeff]/g, '').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2010-\u2015]/g, '-').replace(/[ \t\u00a0\u2002-\u200a\u202f]+/g, ' ').replace(/ ([:,.;])/g, '$1');
}
function htmlToLines(html) {
  const text = html.replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/\r?\n/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|li|h\d|tr|td|th|div|section|ul|ol|dd|dt|header|footer|article)>/gi, '\n').replace(/<[^>]+>/g, ' ');
  return tidy(text).split('\n').map(l => l.trim()).filter(Boolean);
}

/* Phone numbers ------------------------------------------------------- */
const PHONE = /(?<![\d/])(?:\+?1[ .-]{0,2})?\(?(\d{3})\)?[ .-]{0,3}(\d{3})[ .-]{0,3}(\d{4})(?!\d)/g;
function phonesIn(text) { return [...text.matchAll(PHONE)].map(m => m[1] + m[2] + m[3]); }

/* Times: "7:30am - 12pm", "3:30 - 5:00 pm", "6 PM to 8 AM" ------------- */
const TIME = String.raw`(noon|midnight|\d{1,2}(?::\d{2})?)\s*([ap]\.?\s?m\b\.?)?`;
const RANGE = String.raw`${TIME}\s*(?:-|to|until)\s*${TIME}`;
function minutes(num, half) {
  if (/noon/i.test(num)) return 720;
  if (/midnight/i.test(num)) return 0;
  const [h, m] = num.split(':').map(Number);
  if (h < 1 || h > 12 || (m || 0) > 59 || !half) return null;
  return (h % 12) * 60 + (m || 0) + (/^p/i.test(half) ? 720 : 0);
}
const hhmm = min => String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');
function toRange(m) {
  const close = minutes(m[3], m[4]);
  if (close === null) return null;
  let open = minutes(m[1], m[2]);
  if (open === null) { // "3:30 - 5:00 pm" and "10 - 12 pm": the start borrows the end's half unless that runs backwards.
    const same = minutes(m[1], m[4] || 'pm');
    if (same === null) return null;
    open = same < (close || 1440) ? same : (same + 720) % 1440;
  }
  return [hhmm(open), close === 0 ? '24:00' : hhmm(close)];
}
function rangesIn(text) { return [...text.matchAll(new RegExp(RANGE, 'gi'))].map(toRange).filter(Boolean); }

/* Days: "Mon, Tue & Thu", "Monday through Friday", "Daily" ------------- */
const NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY = String.raw`(?:sun|mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?)(?:days?)?\b\.?`;
const DAY_GROUP = String.raw`(?:every ?day|daily|7 days(?: a week)?|seven days(?: a week)?|weekdays|weekends?|${DAY}(?:\s*(?:,\s*and|,|&|and|-|to|through|thru)\s*${DAY})*)`;
function daysIn(text) {
  if (/every ?day|daily|7 days|seven days/i.test(text)) return '0123456';
  const on = new Set();
  if (/weekdays/i.test(text)) [1, 2, 3, 4, 5].forEach(d => on.add(d));
  if (/weekends?\b/i.test(text)) [0, 6].forEach(d => on.add(d));
  const index = w => NAMES.indexOf(w.slice(0, 3).toLowerCase());
  const spans = new RegExp(`(${DAY})(?:\\s*(-|to|through|thru)\\s*(${DAY}))?`, 'gi');
  for (const m of text.matchAll(spans)) { const a = index(m[1]); on.add(a); if (m[3]) { const b = index(m[3]); for (let d = a; d !== b; d = (d + 1) % 7) on.add(d); on.add(b); } }
  return on.size ? [...on].sort().join('') : null;
}
/* A timetable in reading order: each time range belongs to the days named before it. */
function schedule(text) {
  const out = []; let days = null, shut = false;
  for (const m of text.matchAll(new RegExp(`(${DAY_GROUP})|(closed)|(${RANGE})`, 'gi'))) {
    if (m[1]) { days = daysIn(m[1]); if (!/closed\s*$/i.test(text.slice(Math.max(0, m.index - 8), m.index))) shut = false; }
    else if (m[2]) shut = true;
    else { const r = toRange([m[3], m[4], m[5], m[6], m[7]]); if (r && days) out.push({ days, open: r[0], close: r[1], shut }); }
  }
  return out;
}

/* Closing dates: "closed 12/23/26 through 12/28/26, 12/31/26, and 1/1/2027" */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?`;
const DATE = String.raw`(?:(?:${DAY}),?\s*)?(?:(\d{1,2})\/(\d{1,2})\/(\d{2,4})|(${MONTH})\s*(\d{1,2})\s?(?:st|nd|rd|th)?\b(?:,?\s*(20\d{2}))?)`;
const pad = n => String(n).padStart(2, '0');
function addDays(date, n) { const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function daysBetween(a, b) { return Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000); }
function realDate(y, m, d) { const s = y + '-' + pad(m) + '-' + pad(d); const t = new Date(s + 'T12:00:00Z'); return t.getUTCMonth() + 1 === m && t.getUTCDate() === d ? s : null; }
function toDate(g, today, year) {
  if (g[1]) return realDate(+g[3] < 100 ? 2000 + +g[3] : +g[3], +g[1], +g[2]);
  const m = MONTHS.indexOf(g[4].slice(0, 3).toLowerCase()) + 1, d = +g[5];
  if (g[6] || year) return realDate(+(g[6] || year), m, d);
  const y = +today.slice(0, 4); // No year given: take the closest one.
  return [y - 1, y, y + 1].map(x => realDate(x, m, d)).filter(Boolean).sort((a, b) => Math.abs(daysBetween(today, a)) - Math.abs(daysBetween(today, b)))[0] || null;
}
function dateSpans(text, today, year) {
  const spans = [], rx = new RegExp(`${DATE}(?:\\s*(?:-|to|through|thru|until)\\s*${DATE})?`, 'gi');
  for (const m of text.matchAll(rx)) {
    const from = toDate(m.slice(0, 7), today, year); let to = from;
    if (m[7] || m[10]) { to = toDate([null].concat(m.slice(7, 13)), today, year); if (to && from && to < from) to = null; }
    if (from && to && daysBetween(from, to) <= 120) spans.push([from, to]);
  }
  return spans;
}
/* Returns {text, closed} for closings that are still ahead or under way, else null.
   `doubt` means the sentence may be about something else, such as the office rather than the service. */
function closures(lines, today) {
  const found = [], words = []; let doubt = false;
  lines.forEach((line, i) => {
    const m = line.match(/\b(?:be |is |are )?closed\b(.*)$/i);
    if (!m || line.length > 400) return;
    if (/\b(offices?|administrative|registration|applications?|enrollment|road|street closure|parking)\b/i.test(line) && dateSpans(m[1], today).some(x => keep(x, today))) doubt = true;
    const holidays = line.match(/following holidays(?: in (20\d{2}))?/i);
    if (holidays) {
      for (let k = i + 1; k < Math.min(lines.length, i + 16); k++) { const s = dateSpans(lines[k], today, holidays[1]); if (!s.length) break; s.forEach(x => { found.push(x); if (keep(x, today)) words.push((words.length ? '' : 'Closed: ') + lines[k].replace(/ (st|nd|rd|th)\b/, '$1') + '.'); }); }
      return;
    }
    const spans = dateSpans(m[1].split(/\b(?:reopen|re-open|open again)/i)[0], today);
    if (spans.length) { spans.forEach(x => found.push(x)); if (spans.some(x => keep(x, today))) words.push(line); }
  });
  const closed = merge(found.filter(x => keep(x, today)));
  return closed.length ? { text: words.join(' ').slice(0, 220), closed, doubt } : null;
}
function keep(span, today) { return span[1] >= today && daysBetween(today, span[0]) <= 45; }
function merge(spans) {
  const out = [];
  spans.slice().sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).forEach(s => { const last = out[out.length - 1]; if (last && s[0] <= addDays(last[1], 1)) { if (s[1] > last[1]) last[1] = s[1]; } else out.push(s.slice()); });
  return out;
}

/* Addresses ------------------------------------------------------------ */
const SUFFIX = { street: 'st', avenue: 'ave', boulevard: 'blvd', drive: 'dr', road: 'rd', place: 'pl', lane: 'ln', court: 'ct', way: 'way' };
function streetKey(address) {
  return tidy(address).split(/,|@|\(| at /)[0].toLowerCase().replace(/['.]/g, '').replace(/\s+/g, ' ').trim().split(' ').map(w => SUFFIX[w] || w).join(' ');
}
const zipOf = address => (address.match(/\b(94\d{3})\b(?!.*\b94\d{3}\b)/) || [])[1] || '';

class Page {
  constructor(url, lines, city) { this.url = url; this.lines = lines; this.city = city || null; this.text = lines.join('\n'); this.digits = lines.join(' ').replace(/(\d)[ ().-]+(?=\d)/g, '$1'); }
  indexOf(re) { const i = this.lines.findIndex(l => re.test(l)); if (i < 0) throw new NotFound('找不到 ' + re.source); return i; }
  /* Text from the first line matching `from`, up to (not including) a line matching `to`, at most `max` lines. */
  part(from, to, max) {
    const i = this.indexOf(from), first = this.lines[i].slice(this.lines[i].search(from)); let end = Math.min(this.lines.length, i + (max || 12));
    if (to) { const k = this.lines.findIndex((l, n) => n > i && to.test(l)); if (k > 0) end = Math.min(end, k); }
    return [first].concat(this.lines.slice(i + 1, end)).join('\n');
  }
  range(label, max) { const r = rangesIn(this.part(label, null, max || 2).replace(label, ' ')); if (!r.length) throw new NotFound('时间：' + label.source); return r[0]; }
  schedule(from, to, max) { const s = schedule(this.part(from, to, max).replace(from, ' ')); if (!s.length) throw new NotFound('时间表：' + from.source); return s; }
  phone(label, max) { const p = phonesIn(this.part(label, null, max || 3)); if (!p.length) throw new NotFound('电话：' + label.source); return p[0]; }
  has(re) { return re.test(this.text); }
  hasPhone(n) { return this.digits.includes(n); }
  hasAddress(address) { const [num, ...rest] = streetKey(address).split(' '), name = rest.filter(w => !Object.values(SUFFIX).includes(w))[0]; return new RegExp('\\b' + num + '\\s+(?:' + rest[0] + '|' + name + ')', 'i').test(this.text.replace(/['.]/g, '')); }
  closures(today) { return closures(this.lines, today); }
}

module.exports = { NotFound, Page, htmlToLines, tidy, phonesIn, rangesIn, daysIn, schedule, dateSpans, closures, merge, addDays, daysBetween, streetKey, zipOf, hhmm };
