'use strict';
// Finds coordinates from public sources: the city's address database first, OpenStreetMap second.
const UA = { 'User-Agent': 'sf-neighbor-directory/2.0 (+https://sf-vulnerable-hub.vercel.app; address check)' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const SUFFIX = { STREET: 'ST', AVENUE: 'AVE', BOULEVARD: 'BLVD', DRIVE: 'DR', PLACE: 'PL', ROAD: 'RD', WAY: 'WAY' };

// Free public services sometimes answer with an empty or HTML error page; wait and ask again.
async function retry(fn, times, wait) {
  let last;
  for (let i = 0; i < times; i++) {
    try { return await fn(); } catch (e) { last = e; await sleep(wait * (i + 1)); }
  }
  throw last;
}
function easAddress(address) {
  const parts = address.split(/[,@]/)[0].toUpperCase().replace(/['’.]/g, '').replace(/\s+/g, ' ').trim().split(' ');
  return parts.map((p, i) => (i === 0 ? p : /^\d(ST|ND|RD|TH)$/.test(p) ? '0' + p : i === parts.length - 1 && SUFFIX[p] ? SUFFIX[p] : p)).join(' ');
}
/* Returns {lat, lng, area, zip, source} or null when the city has no such address. */
async function fromEAS(address) {
  const q = easAddress(address), url = 'https://data.sfgov.org/resource/ramy-di5m.json?$limit=5&$where=' + encodeURIComponent("address='" + q.replace(/'/g, "''") + "'");
  const rows = await retry(async () => (await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) })).json(), 4, 3000);
  await sleep(1100);
  const zip = (address.match(/\b(94\d{3})\b(?!.*\b94\d{3}\b)/) || [])[1], row = rows.find(r => r.zip_code === zip) || rows[0];
  return row ? { lat: +(+row.latitude).toFixed(6), lng: +(+row.longitude).toFixed(6), area: row.nhood, zip: row.zip_code, source: 'DataSF EAS', matched: q } : null;
}
async function fromIntersection(a, b) {
  const box = '37.70,-122.52,37.84,-122.35';
  const query = '[out:json][timeout:25];way["highway"]["name"="' + a + '"](' + box + ')->.a;way["highway"]["name"="' + b + '"](' + box + ')->.b;node(w.a)(w.b);out;';
  const data = await retry(async () => (await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded' }, UA), body: 'data=' + encodeURIComponent(query), signal: AbortSignal.timeout(40000) })).json(), 3, 8000);
  const el = data.elements || [], mean = k => +(el.reduce((s, e) => s + e[k], 0) / el.length).toFixed(6);
  return el.length ? { lat: mean('lat'), lng: mean('lon'), source: 'OSM Overpass intersection' } : null;
}
async function fromPlace(q) {
  const rows = await (await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&viewbox=-122.52,37.84,-122.35,37.70&bounded=1&q=' + encodeURIComponent(q), { headers: UA, signal: AbortSignal.timeout(20000) })).json();
  await sleep(1100);
  return rows[0] ? { lat: +(+rows[0].lat).toFixed(6), lng: +(+rows[0].lon).toFixed(6), source: 'OSM Nominatim', matched: rows[0].display_name } : null;
}
module.exports = { fromEAS, fromIntersection, fromPlace };
