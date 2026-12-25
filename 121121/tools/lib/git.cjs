'use strict';
// Git for the scripts that run on the owner's computer. Uses Git from PATH or the copy inside GitHub Desktop.
const fs = require('node:fs'), path = require('node:path'), dns = require('node:dns/promises'), crypto = require('node:crypto'), { execFileSync } = require('node:child_process');
const CLONE = path.join(process.env.USERPROFILE || '', 'Documents/GitHub/sf-vulnerable-hub'), LIMIT = { maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] };

function findGit() {
  const base = path.join(process.env.LOCALAPPDATA || '', 'GitHubDesktop'), apps = fs.existsSync(base) ? fs.readdirSync(base).filter(n => n.startsWith('app-')).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })) : [];
  const found = (process.env.PATH || '').split(path.delimiter).filter(Boolean).map(d => path.join(d, process.platform === 'win32' ? 'git.exe' : 'git')).concat(apps.map(a => path.join(base, a, 'resources/app/git/cmd/git.exe'))).find(f => fs.existsSync(f));
  if (!found) throw new Error('找不到 Git，请先安装 GitHub Desktop。');
  return found;
}
function open(repo) {
  const file = findGit(); let lookup = [];
  if (!fs.existsSync(path.join(repo, '.git'))) throw new Error('不是 Git 仓库：' + repo + '。请先在 GitHub Desktop 里克隆 lisirith/sf-vulnerable-hub。');
  const raw = (args, options) => execFileSync(file, ['-C', repo, ...lookup, ...args], Object.assign({}, LIMIT, options));
  const git = (...args) => raw(args, { encoding: 'utf8' }).trim();
  const tryGit = (...args) => { try { return git(...args); } catch (_) { return null; } };
  /* Gets the newest version from GitHub, or says why it could not. */
  async function fetchLatest() {
    const attempt = () => { try { raw(['fetch', 'origin'], { encoding: 'utf8' }); return ''; } catch (e) { return String(e.stderr || e.message).trim().split('\n').pop(); } };
    let why = attempt();
    if (/resolve host/i.test(why)) { // Some VPN apps break Git's own name lookup while the rest of the computer still finds GitHub.
      const ip = await dns.lookup('github.com', { family: 4 }).then(r => r.address, () => null);
      if (ip) { lookup = ['-c', 'http.curloptResolve=github.com:443:' + ip]; why = attempt(); }
    } else if (why) { await new Promise(r => setTimeout(r, 2000)); why = attempt(); } // GitHub Desktop may be using the repository right now.
    if (why) throw new Error('没能从 GitHub 取回最新版本（' + why + '）。请检查网络，或关掉加速器后再试。');
  }
  /* Blob ids of files in a commit, in one call: path -> id. */
  const ids = (commit, paths) => new Map(git('ls-tree', commit, '--', ...paths).split('\n').map(l => l.match(/ blob (\w+)\t(.+)$/)).filter(Boolean).map(m => [m[2], m[1]]));
  return { git, tryGit, raw, fetchLatest, ids };
}
/* The id Git gives a text file, whatever its line endings are here. */
function blobId(file) {
  const b = Buffer.from(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
  return crypto.createHash('sha1').update('blob ' + b.length + '\0').update(b).digest('hex');
}
module.exports = { CLONE, open, blobId, findGit };
