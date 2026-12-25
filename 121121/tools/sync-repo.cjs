'use strict';
// Copies this project and the finished site into the local clone of the GitHub repository. Pushing main updates Vercel.
// Repository root = the live site. Repository 121121/ = this project's source.
// Usage: node tools/sync-repo.cjs [path-to-clone] [--mine] [--offline]
//
// GitHub updates the data every day by itself, so the copy on this computer is usually older. This script first
// brings those updates here, and stops if both sides changed the same file, so neither side is lost.
const fs = require('node:fs'), path = require('node:path'), dns = require('node:dns/promises'), crypto = require('node:crypto'), { execFileSync } = require('node:child_process');
const { copySite, SOURCE_DIR } = require('./lib/publish.cjs');
const root = path.resolve(__dirname, '..'), given = process.argv.slice(2).filter(a => !a.startsWith('--'))[0];
const repo = path.resolve(given || path.join(process.env.USERPROFILE || '', 'Documents/GitHub/sf-vulnerable-hub'));
const SHARED = ['data/resources.json', 'data/foodbank.json', 'data/auto-state.json', 'UPDATES.md', 'qa/auto-report.json'];
const BOT = 'github-actions[bot]', MARK = 'sfneighbor.synced';

function findGit() {
  const base = path.join(process.env.LOCALAPPDATA || '', 'GitHubDesktop'), apps = fs.existsSync(base) ? fs.readdirSync(base).filter(n => n.startsWith('app-')).sort().reverse() : [];
  for (const g of ['git'].concat(apps.map(a => path.join(base, a, 'resources/app/git/cmd/git.exe')))) { try { execFileSync(g, ['--version'], { stdio: 'ignore' }); return g; } catch (_) { /* try next */ } }
  throw new Error('找不到 Git，请先安装 GitHub Desktop。');
}
const gitPath = findGit(), limit = { maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] };
const git = (...args) => execFileSync(gitPath, ['-C', repo, ...args], Object.assign({ encoding: 'utf8' }, limit)).trim();
const tryGit = (...args) => { try { return git(...args); } catch (_) { return null; } };
async function fetchLatest() {
  if (tryGit('fetch', 'origin') !== null) return true;
  // Some VPN apps break Git's own name lookup while the rest of the computer still finds GitHub.
  const ip = await dns.lookup('github.com', { family: 4 }).then(r => r.address, () => null);
  return !!ip && tryGit('-c', 'http.curloptResolve=github.com:443:' + ip, 'fetch', 'origin') !== null;
}

(async () => {
  if (!fs.existsSync(path.join(repo, '.git'))) throw new Error('不是 Git 仓库：' + repo);
  // 1. Get the latest from GitHub.
  if (!process.argv.includes('--offline') && !await fetchLatest()) throw new Error('连不上 GitHub，无法确认线上有没有更新。请检查网络或关掉加速器后重试；确定要离线继续时加上 --offline。');
  if (git('rev-list', '--count', 'HEAD..origin/main') !== '0') {
    if (git('status', '--porcelain')) throw new Error('GitHub 上有新的自动更新，但本机仓库还有没提交的改动。请先在 GitHub Desktop 提交或放弃这些改动，再重新运行。');
    git('merge', '--ff-only', 'origin/main'); console.log('已取回 GitHub 上的最新版本。');
  }
  // 2. Bring data that GitHub updated back into this project. The commit of the last sync tells which side changed.
  const noted = tryGit('config', '--local', '--get', MARK), base = noted && tryGit('merge-base', '--is-ancestor', noted, 'HEAD') !== null ? noted : null;
  const paths = SHARED.map(n => SOURCE_DIR + '/' + n), latest = new Map(), seen = new Map(), clash = [], take = [];
  git('ls-tree', 'HEAD', '--', ...paths).split('\n').forEach(l => { const m = l.match(/ blob (\w+)\t(.+)$/); if (m) latest.set(m[2], m[1]); });
  // Versions GitHub has had since then. Older ones do not count: going back to an old value is an edit too.
  git('log', '--format=', '--raw', '--no-abbrev', '--no-renames', ...(base ? [base + '..HEAD'] : []), '--', ...paths).split('\n').forEach(l => { const m = l.match(/^:\d+ \d+ (\w+) (\w+) \w\t(.+)$/); if (m) seen.set(m[3], (seen.get(m[3]) || []).concat(m[1], m[2])); });
  const idOf = f => { const b = Buffer.from(fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')); return crypto.createHash('sha1').update('blob ' + b.length + '\0').update(b).digest('hex'); };
  SHARED.forEach((name, i) => {
    const mine = path.join(root, name), id = latest.get(paths[i]), here = fs.existsSync(mine) ? idOf(mine) : null, past = seen.get(paths[i]) || [];
    if (!id || here === id) return; // Not in the repository yet, or the same on both sides.
    if (here === null || past.includes(here)) take.push({ name, mine, id });
    else if ((base ? past.length > 0 : git('log', '-1', '--format=%an', '--', paths[i]) === BOT) && !process.argv.includes('--mine')) clash.push(name);
  });
  if (clash.length) throw new Error('这些文件在本机和 GitHub 上都改过，需要先合并：' + clash.join('、') + '。确定以本机为准时加上 --mine。');
  for (const { name, mine, id } of take) { // Only once every file is settled, so a stop leaves nothing half done.
    fs.mkdirSync(path.dirname(mine), { recursive: true });
    fs.writeFileSync(mine, execFileSync(gitPath, ['-C', repo, 'cat-file', 'blob', id], limit)); console.log('已取回较新的 ' + name);
  }
  // 3. Build, then place the site, the source and the daily job.
  require('./package.cjs');
  copySite(path.join(root, 'dist'), repo);
  // Never publish backups, local tool settings, Git data or paths from this computer.
  const skip = new Set(['.original', '.claude', '.git', '.gitignore', path.join('tools', 'local-node.txt')]);
  const source = path.join(repo, SOURCE_DIR);
  fs.rmSync(source, { recursive: true, force: true });
  fs.cpSync(root, source, { recursive: true, filter: from => !skip.has(path.relative(root, from)) && path.basename(from) !== '.git' });
  // Same line endings on Windows and on GitHub; otherwise GitHub Desktop lists files that did not really change.
  fs.writeFileSync(path.join(repo, '.gitattributes'), '* text=auto eol=lf\n*.cmd -text\n');
  fs.mkdirSync(path.join(repo, '.github/workflows'), { recursive: true });
  fs.copyFileSync(path.join(root, 'automation/auto-update.yml'), path.join(repo, '.github/workflows/auto-update.yml'));
  git('config', '--local', MARK, git('rev-parse', 'HEAD'));
  console.log('Repository updated at ' + repo + '. Review, commit and push it in GitHub Desktop.');
})().catch(e => { console.error('没有同步：' + e.message); process.exitCode = 1; });
