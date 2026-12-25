'use strict';
// Fills missing lat/lng in data/resources.json and logs where each came from. Run by hand after adding a place;
// the daily check looks up coordinates for its own changes. `--all` looks everything up again.
const fs = require('node:fs'), path = require('node:path'), G = require('./lib/geo.cjs');
const file = path.resolve(__dirname, '../data/resources.json'), logFile = path.resolve(__dirname, '../data/geocoding.json');
(async () => {
  const data = JSON.parse(fs.readFileSync(file, 'utf8')), all = process.argv.includes('--all');
  let log = [];
  if (!all) { try { log = JSON.parse(fs.readFileSync(logFile, 'utf8')).entries || []; } catch (_) { /* first run */ } }
  const cache = new Map(), problems = [];
  for (const r of data.resources) {
    if (!all && Number.isFinite(r.lat) && Number.isFinite(r.lng)) continue;
    let hit = null;
    try {
      if (r.address) {
        if (!cache.has(r.address)) cache.set(r.address, await G.fromEAS(r.address) || await G.fromPlace(r.address));
        hit = cache.get(r.address);
        if (hit && hit.zip && !r.address.includes(hit.zip)) problems.push(r.id + ': ZIP differs in the city database for ' + r.address);
        if (hit && !hit.zip) problems.push(r.id + ': not in the city address database; used OpenStreetMap for ' + r.address);
      } else if (r.cross) hit = await G.fromIntersection(r.cross[0], r.cross[1]);
      else if (r.place) hit = await G.fromPlace(r.place);
      else continue;
    } catch (e) { problems.push(r.id + ': ' + e.message); continue; }
    if (!hit) { problems.push(r.id + ': no match for ' + (r.address || r.cross || r.place)); continue; }
    r.lat = hit.lat; r.lng = hit.lng;
    if (!r.area && hit.area) r.area = hit.area;
    log = log.filter(x => x.id !== r.id).concat({ id: r.id, query: r.address || r.cross || r.place, lat: r.lat, lng: r.lng, source: hit.source, matched: hit.matched || null });
  }
  fs.writeFileSync(file, JSON.stringify(data, null, 1) + '\n');
  fs.writeFileSync(logFile, JSON.stringify({ generated: new Date().toISOString(), entries: log, problems }, null, 1) + '\n');
  console.log('Coordinates on file:', log.length, problems.length ? '\nPROBLEMS:\n' + problems.join('\n') : '\nNo problems');
})();
