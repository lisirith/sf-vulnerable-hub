'use strict';
// Plays through updates from both sides in throwaway repositories: the owner works on this project, the daily
// job works on GitHub, and tools/sync-repo.cjs must never lose what either of them did.
const { describe, it } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { execFile, execFileSync } = require('node:child_process');
const project = path.resolve(__dirname, '..'), BIG = { encoding: 'utf8', maxBuffer: 1e8 };
const run = (file, args) => new Promise(done => execFile(file, args, BIG, (e, out, err) => done({ code: e ? e.code : 0, out: out + err })));
const gitPath = (() => { const base = path.join(process.env.LOCALAPPDATA || '', 'GitHubDesktop'), apps = fs.existsSync(base) ? fs.readdirSync(base).filter(n => n.startsWith('app-')).sort().reverse() : []; for (const g of ['git'].concat(apps.map(a => path.join(base, a, 'resources/app/git/cmd/git.exe')))) { try { execFileSync(g, ['--version'], { stdio: 'ignore' }); return g; } catch (_) { /* next */ } } return null; })();

async function sandbox(play) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-neighbor-sync-')), home = path.join(work, 'project'), bare = path.join(work, 'github.git'), clone = path.join(work, 'clone'), job = path.join(work, 'job');
  try {
    const git = async (cwd, ...a) => { const r = await run(gitPath, ['-C', cwd, ...a]); assert.equal(r.code, 0, a.join(' ') + '\n' + r.out); return r.out.trim(); };
    const save = async (cwd, name, text) => { await git(cwd, 'add', '-A'); await git(cwd, '-c', 'user.name=' + name, '-c', 'user.email=someone@example.invalid', 'commit', '-qm', text); await git(cwd, 'push', '-q', 'origin', 'HEAD:main'); };
    const file = dir => path.join(dir, 'data/resources.json'), load = dir => JSON.parse(fs.readFileSync(file(dir), 'utf8'));
    const edit = (dir, id, change) => { const d = load(dir); change(d.resources.find(r => r.id === id)); fs.writeFileSync(file(dir), JSON.stringify(d, null, 1) + '\n'); };
    fs.cpSync(project, home, { recursive: true, filter: f => !/^(\.original|\.claude|\.git|qa|dist)(\\|\/|$)/.test(path.relative(project, f)) });
    await run(gitPath, ['init', '-q', '--bare', '--initial-branch=main', bare]); await run(gitPath, ['clone', '-q', bare, job]);
    fs.writeFileSync(path.join(job, 'first.txt'), 'first\n'); await save(job, 'owner', 'first'); await run(gitPath, ['clone', '-q', bare, clone]);
    const s = {
      home, clone, git, edit, place: (dir, id) => load(dir).resources.find(r => r.id === id), published: path.join(clone, '121121'),
      sync: (...flags) => run(process.execPath, [path.join(home, 'tools/sync-repo.cjs'), clone, ...flags]),
      owner: text => save(clone, 'owner', text),
      robot: async (id, change) => { await git(job, 'pull', '-q', 'origin', 'main'); edit(path.join(job, '121121'), id, change); await save(job, 'github-actions[bot]', 'Auto update'); }
    };
    const first = await s.sync(); assert.equal(first.code, 0, first.out); await s.owner('site');
    await play(s);
  } finally { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}

describe('Two-way sync', { concurrency: true, skip: !gitPath && 'Git is not installed' }, () => {
  it('brings updates home, and going back to an old value counts as an edit', () => sandbox(async s => {
    assert(fs.existsSync(path.join(s.clone, '.github/workflows/auto-update.yml')) && fs.existsSync(path.join(s.clone, 'index.html')));
    await s.robot('glide', x => { x.unconfirmed = '2026-12-24'; });
    let r = await s.sync(); assert.equal(r.code, 0, r.out); assert.equal(s.place(s.home, 'glide').unconfirmed, '2026-12-24'); await s.owner('rebuild');
    // Taking the mark off gives the file exactly the content it had two versions ago. That is not an outdated copy.
    s.edit(s.home, 'glide', x => { delete x.unconfirmed; });
    r = await s.sync(); assert.equal(r.code, 0, r.out); assert(!s.place(s.home, 'glide').unconfirmed); assert(!s.place(s.published, 'glide').unconfirmed); await s.owner('clear mark');
    await s.robot('dolores', x => { x.phone = '4155550100'; });
    r = await s.sync(); assert.equal(r.code, 0, r.out); assert.equal(s.place(s.home, 'dolores').phone, '4155550100'); assert(!s.place(s.home, 'glide').unconfirmed);
  }));
  it('stops when both sides changed the same file, and changes nothing then', () => sandbox(async s => {
    assert.equal((await s.sync()).code, 0); assert.equal(await s.git(s.clone, 'status', '--porcelain'), '', 'nothing changed, nothing to commit');
    await s.robot('dolores', x => { x.phone = '4155550101'; }); s.edit(s.home, 'glide', x => { x.phone = '4155550102'; });
    let r = await s.sync(); assert.equal(r.code, 1); assert.match(r.out, /都改过/);
    assert.equal(s.place(s.home, 'glide').phone, '4155550102'); assert.notEqual(s.place(s.home, 'dolores').phone, '4155550101'); assert.equal(s.place(s.published, 'dolores').phone, '4155550101');
    r = await s.sync('--mine'); assert.equal(r.code, 0, r.out); assert.equal(s.place(s.published, 'glide').phone, '4155550102');
    // Work that was copied but never committed is not lost when GitHub has news.
    await s.robot('glide', x => { x.name = 'GLIDE!'; });
    r = await s.sync(); assert.equal(r.code, 1); assert.match(r.out, /还有没提交的改动/); assert.equal(s.place(s.published, 'glide').phone, '4155550102');
  }));
});
