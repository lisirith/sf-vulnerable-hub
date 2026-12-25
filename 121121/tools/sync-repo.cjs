'use strict';
// Copies this project and the finished site into the local clone of the GitHub repository. Pushing main updates Vercel.
// Repository root = the live site. Repository 121121/ = this project's source.
// Usage: node tools/sync-repo.cjs [path-to-clone] [--mine] [--offline]
//
// GitHub updates the data every day by itself, so the copy on this computer is usually older. This script first
// brings those updates here, and stops if both sides changed the same file, so neither side is lost.
const fs = require('node:fs'), path = require('node:path'), Git = require('./lib/git.cjs');
const { copySite, SOURCE_DIR } = require('./lib/publish.cjs');
const root = path.resolve(__dirname, '..'), given = process.argv.slice(2).filter(a => !a.startsWith('--'))[0], repo = path.resolve(given || Git.CLONE);
const SHARED = ['data/resources.json', 'data/foodbank.json', 'data/auto-state.json', 'UPDATES.md', 'qa/auto-report.json'];
const BOT = 'github-actions[bot]', MARK = 'sfneighbor.synced';

(async () => {
  const { git, tryGit, raw, fetchLatest, ids } = Git.open(repo);
  // 1. Get the latest from GitHub.
  if (!process.argv.includes('--offline')) await fetchLatest().catch(e => { throw new Error(e.message + '确定要离线继续时加上 --offline。'); });
  if (git('rev-list', '--count', 'HEAD..origin/main') !== '0') {
    if (git('status', '--porcelain')) throw new Error('GitHub 上有新的自动更新，但本机仓库还有没提交的改动。请先在 GitHub Desktop 提交或放弃这些改动，再重新运行。');
    git('merge', '--ff-only', 'origin/main'); console.log('已取回 GitHub 上的最新版本。');
  }
  // 2. Bring data that GitHub updated back into this project. The commit of the last sync tells which side changed.
  const noted = tryGit('config', '--local', '--get', MARK), base = noted && tryGit('merge-base', '--is-ancestor', noted, 'HEAD') !== null ? noted : null;
  const paths = SHARED.map(n => SOURCE_DIR + '/' + n), latest = ids('HEAD', paths), seen = new Map(), clash = [], take = [];
  // Versions GitHub has had since then. Older ones do not count: going back to an old value is an edit too.
  git('log', '--format=', '--raw', '--no-abbrev', '--no-renames', ...(base ? [base + '..HEAD'] : []), '--', ...paths).split('\n').forEach(l => { const m = l.match(/^:\d+ \d+ (\w+) (\w+) \w\t(.+)$/); if (m) seen.set(m[3], (seen.get(m[3]) || []).concat(m[1], m[2])); });
  SHARED.forEach((name, i) => {
    const mine = path.join(root, name), id = latest.get(paths[i]), here = fs.existsSync(mine) ? Git.blobId(mine) : null, past = seen.get(paths[i]) || [];
    if (!id || here === id) return; // Not in the repository yet, or the same on both sides.
    if (here === null || past.includes(here)) take.push({ name, mine, id });
    else if ((base ? past.length > 0 : git('log', '-1', '--format=%an', '--', paths[i]) === BOT) && !process.argv.includes('--mine')) clash.push(name);
  });
  if (clash.length) throw new Error('这些文件在本机和 GitHub 上都改过，需要先合并：' + clash.join('、') + '。确定以本机为准时加上 --mine。');
  for (const { name, mine, id } of take) { // Only once every file is settled, so a stop leaves nothing half done.
    fs.mkdirSync(path.dirname(mine), { recursive: true });
    fs.writeFileSync(mine, raw(['cat-file', 'blob', id])); console.log('已取回较新的 ' + name);
  }
  // 3. Build, then place the site, the source and the daily job.
  require('./package.cjs');
  copySite(path.join(root, 'dist'), repo);
  // Never publish backups, local tool settings, Git data, this computer's log or its paths.
  const skip = new Set(['.original', '.claude', '.git', '.gitignore', '补查记录.txt', path.join('tools', 'local-node.txt')]);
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
