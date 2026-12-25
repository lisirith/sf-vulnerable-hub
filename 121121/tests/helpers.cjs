'use strict';
// Shared by the tests: saved copies of the official pages, a stand-in for the internet, and throwaway repositories.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { execFile } = require('node:child_process');
const project = path.resolve(__dirname, '..'), fixture = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'));

/* Official pages as they were on 24 December 2026, turned back into what a server would send. */
const escape = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const body = p => (p.raw ? p.raw : p.cards ? p.cards.map(c => '<li class="usa-card__container item-list">' + c + '</li>').join('') + '<p>x</p>'.repeat(10) : p.page ? '<script id="__NEXT_DATA__" type="application/json">' + JSON.stringify({ props: { pageProps: { page: Object.assign({ pad: Array(8).fill('.') }, p.page) } } }) + '</script>' : p.lines.concat(Array(8).fill('.')).map(l => '<p>' + escape(l) + '</p>').join(''));
const rawFood = (places, generated) => JSON.stringify({ generated_at: generated, sites: places.map(p => ({ id: p.id.replace(/^fb-[a-z]+-/, ''), type: p.kind, county: 'sf', name: p.name, address: p.address.split(',')[0], city: 'San Francisco', zip: p.zip, lat: p.lat, lng: p.lng, phone: p.phoneIsHotline ? null : p.phone, status: p.status, distro_day: p.day || null, distro_start: p.start || null, distro_end: p.end || null, distro_next: p.next, enroll_pattern: p.enroll || null, enroll_time: p.enrollTime || null, senior_only: p.senior, wheelchair: p.wheelchair, low_cook: p.lowCook, languages: p.langs, service_zips: p.zips, serves_whole_county: p.whole, info: p.info })) });
const isCity = url => new URL(url).host.endsWith('sf.gov');

/* fetch() for another process: SF_TEST_WEB names a file with { pages, food, foodSource, wall }. */
function fakeWeb(plan) {
  return async url => {
    const u = String(url), answer = (status, text, headers) => ({ status, ok: status >= 200 && status < 300, headers: new Headers(headers), text: async () => text });
    if (plan.wall && isCity(u)) return answer(202, '<!DOCTYPE html><html><head><title></title><script>challenge()</script></head></html>', { 'x-amzn-waf-action': 'challenge' });
    if (u === plan.foodSource) return answer(200, plan.food);
    return plan.pages[u] ? answer(200, body(plan.pages[u])) : answer(403, 'blocked');
  };
}
if (process.env.SF_TEST_WEB) globalThis.fetch = fakeWeb(JSON.parse(fs.readFileSync(process.env.SF_TEST_WEB, 'utf8')));

const run = (file, args, env) => new Promise(done => execFile(file, args, { encoding: 'utf8', maxBuffer: 1e8, env: Object.assign({}, process.env, env) }, (e, out, err) => done({ code: e ? e.code : 0, out: out + err })));
const gitPath = (() => { try { return require('../tools/lib/git.cjs').findGit(); } catch (_) { return null; } })();

/* A project folder, "GitHub", the owner's clone and the daily job's checkout, all in a temporary folder. */
async function sandbox(play, prepare) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-neighbor-test-')), home = path.join(work, 'project'), bare = path.join(work, 'github.git'), clone = path.join(work, 'clone'), job = path.join(work, 'job');
  try {
    const git = async (cwd, ...a) => { const r = await run(gitPath, ['-C', cwd, ...a]); assert.equal(r.code, 0, a.join(' ') + '\n' + r.out); return r.out.trim(); };
    const save = async (cwd, name, text) => { await git(cwd, 'add', '-A'); await git(cwd, '-c', 'user.name=' + name, '-c', 'user.email=someone@example.invalid', 'commit', '-qm', text); await git(cwd, 'push', '-q', 'origin', 'HEAD:main'); };
    const file = dir => path.join(dir, 'data/resources.json'), load = dir => JSON.parse(fs.readFileSync(file(dir), 'utf8'));
    const edit = (dir, id, change) => { const d = load(dir); change(d.resources.find(r => r.id === id)); fs.writeFileSync(file(dir), JSON.stringify(d, null, 1) + '\n'); };
    fs.cpSync(project, home, { recursive: true, filter: f => !/^(\.original|\.claude|\.git|qa|dist|tests|补查记录\.txt)(\\|\/|$)/.test(path.relative(project, f)) });
    if (prepare) prepare(home);
    await run(gitPath, ['init', '-q', '--bare', '--initial-branch=main', bare]); await run(gitPath, ['clone', '-q', bare, job]);
    fs.writeFileSync(path.join(job, 'first.txt'), 'first\n'); await save(job, 'owner', 'first'); await run(gitPath, ['clone', '-q', bare, clone]);
    const s = {
      work, home, clone, job, git, edit, place: (dir, id) => load(dir).resources.find(r => r.id === id), published: path.join(clone, '121121'), source: path.join(job, '121121'),
      sync: (...flags) => run(process.execPath, [path.join(home, 'tools/sync-repo.cjs'), clone, ...flags]),
      owner: text => save(clone, 'owner', text), bot: text => save(job, 'github-actions[bot]', text), pull: () => git(job, 'pull', '-q', 'origin', 'main'),
      robot: async (id, change) => { await s.pull(); edit(s.source, id, change); await s.bot('Auto update'); }
    };
    const first = await s.sync(); assert.equal(first.code, 0, first.out); await s.owner('site');
    await play(s);
  } finally { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
module.exports = { fixture, body, rawFood, isCity, run, gitPath, sandbox };
