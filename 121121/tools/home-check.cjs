'use strict';
// Checks the sources again from this computer. The city's website (sf.gov) asks GitHub's servers to prove they are
// human but answers ordinary computers, so this fills the gap the daily job on GitHub leaves. It uploads data only:
// GitHub then rebuilds, tests and publishes the site. Nothing in the GitHub Desktop folder is touched.
//   node tools/home-check.cjs            check, and upload when there is something new
//   node tools/home-check.cjs --check    only show what would change
//   node tools/home-check.cjs --setup    sign in to GitHub once, then run this every day
//   node tools/home-check.cjs --remove   stop running it every day
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { execFileSync, spawnSync } = require('node:child_process');
const C = require('../js/core.js'), S = require('./lib/sources.cjs'), G = require('./lib/geo.cjs'), Git = require('./lib/git.cjs'), R = require('./lib/report.cjs'), { run } = require('./lib/check.cjs'), { daysBetween } = require('./lib/text.cjs'), { SOURCE_DIR } = require('./lib/publish.cjs');
const root = path.resolve(__dirname, '..'), LOG = path.join(root, '补查记录.txt'), TASK = 'SF Neighbor 每日补查', REFRESH = 6;
const has = name => process.argv.includes(name), arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
// Code that decides what gets published. It must be the published version, never something half edited.
const TOOLS = ['js/core.js', 'tools/lib/check.cjs', 'tools/lib/sources.cjs', 'tools/lib/text.cjs', 'tools/lib/geo.cjs', 'tools/lib/report.cjs'];
const AUTHOR = { GIT_AUTHOR_NAME: 'SF Neighbor home check', GIT_COMMITTER_NAME: 'SF Neighbor home check', GIT_AUTHOR_EMAIL: 'home-check@sf-vulnerable-hub.invalid', GIT_COMMITTER_EMAIL: 'home-check@sf-vulnerable-hub.invalid' };

function say(text) {
  console.log(text);
  if (has('--check')) return;
  let old = []; try { old = fs.readFileSync(LOG, 'utf8').split(/\r?\n/).filter(Boolean); } catch (_) { /* first line */ }
  fs.writeFileSync(LOG, old.concat(new Date().toLocaleString('zh-CN', { hour12: false }) + '  ' + text).slice(-300).join('\r\n') + '\r\n');
}
/* What to upload, or null when GitHub already knows everything. Pure, so it can be tested. */
function toUpload(before, result, today) {
  const was = new Map(before.data.resources.map(r => [r.id, r.checked])), review = result.review.filter(x => x.kind !== 'unread').map(x => (x.kind === 'mass' ? Object.assign({}, x, { url: 'https://www.sf.gov/' }) : x));
  const caughtUp = result.data.resources.filter(r => was.get(r.id) && r.checked && daysBetween(was.get(r.id), r.checked) >= REFRESH).length;
  const asked = JSON.stringify(((before.state || {}).home || {}).review || []) !== JSON.stringify(review);
  if (!result.changes.length && !result.flags.length && !caughtUp && !asked) return null;
  const state = Object.assign({}, result.state, { home: { checked: today, review }, pending: true }); // `pending` asks GitHub to rebuild the site.
  const files = { 'data/resources.json': JSON.stringify(result.data, null, 1) + '\n', 'data/foodbank.json': JSON.stringify(result.foodbank) + '\n', 'data/auto-state.json': JSON.stringify(state, null, 1) + '\n' };
  if (result.changes.length) files['UPDATES.md'] = R.addToLog(before.log, result.changes, today);
  return { files, message: R.commitMessage(result, today, 'Home') };
}
/* Puts files on top of GitHub's version without touching the folder, the branch or the index of the clone. */
function commitOn(repo, parent, files, message) {
  const index = path.join(os.tmpdir(), 'sf-neighbor-index-' + process.pid), env = Object.assign({}, process.env, AUTHOR, { GIT_INDEX_FILE: index }), call = (args, input) => repo.raw(args, { encoding: 'utf8', env, input, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  try {
    call(['read-tree', parent]);
    for (const name of Object.keys(files)) call(['update-index', '--add', '--cacheinfo', '100644,' + call(['hash-object', '-w', '--stdin'], files[name]) + ',' + SOURCE_DIR + '/' + name]);
    return call(['commit-tree', call(['write-tree']), '-p', parent, '-F', '-'], message);
  } finally { fs.rmSync(index, { force: true }); }
}
const pushProblem = text => (/non-fast-forward|fetch first|stale info|failed to update ref|cannot lock ref|behind its remote/i.test(text) ? 'moved' : /could not read Username|Authentication failed|Cannot prompt|terminal prompts disabled|interactivity has been disabled|returned error: 40[13]/i.test(text) ? 'signin' : 'other');
const QUIET = Object.assign({}, process.env, { GCM_INTERACTIVE: 'never', GIT_TERMINAL_PROMPT: '0' }); // A scheduled run never opens a sign-in window.

async function check(repo, attempt) {
  await repo.fetchLatest();
  const parent = repo.git('rev-parse', 'origin/main'), online = repo.ids(parent, TOOLS.map(t => SOURCE_DIR + '/' + t)), other = TOOLS.filter(t => online.get(SOURCE_DIR + '/' + t) !== Git.blobId(path.join(root, t)));
  if (other.length && !has('--check')) { say('跳过：本机的核对工具和线上版本不同（' + other.join('、') + '），可能正在修改。运行 tools/sync-repo.cjs 并推送后会恢复。'); return; }
  const show = name => repo.raw(['cat-file', 'blob', parent + ':' + SOURCE_DIR + '/' + name], { encoding: 'utf8' });
  const today = arg('--today') || C.sfNow().date, before = { data: JSON.parse(show('data/resources.json')), foodbank: JSON.parse(show('data/foodbank.json')), state: JSON.parse(show('data/auto-state.json')), log: repo.tryGit('cat-file', '-e', parent + ':' + SOURCE_DIR + '/UPDATES.md') === null ? '' : show('UPDATES.md') };
  const result = await run({ data: before.data, foodbank: before.foodbank, state: before.state, today, reader: S.makeReader(), geocode: G.fromEAS, crossing: G.fromIntersection });
  const facts = '核对 ' + result.total + ' 条，' + result.confirmed + ' 条确认无误' + (result.unread.length ? '；读不到 ' + R.perSite(result.unread) : '');
  result.changes.forEach(c => say('更新  ' + R.describe(c))); result.review.forEach(x => say('待确认  ' + x.name + '：' + R.oneLine(x.what)));
  const send = toUpload(before, result, today);
  if (!send) { say(facts + '。没有新内容，不用上传。'); return; }
  if (has('--check')) { say(facts + '。会上传：' + Object.keys(send.files).join('、')); return; }
  const commit = commitOn(repo, parent, send.files, send.message);
  try { repo.raw(['push', '--quiet', 'origin', commit + ':refs/heads/main'], { encoding: 'utf8', env: QUIET }); } catch (e) {
    const why = String(e.stderr || e.message), kind = pushProblem(why);
    if (kind === 'moved' && attempt < 2) return check(repo, attempt + 1); // GitHub published something meanwhile: start again from there.
    throw new Error(kind === 'signin' ? 'GitHub 登录已失效。请双击“开启每日补查.cmd”重新登录一次。' : '上传失败：' + why.trim().split('\n').pop());
  }
  say(facts + '。已上传，更新 ' + result.changes.length + ' 处；GitHub 会在几分钟内重建并发布网站。');
}

/* Windows Task Scheduler: once a day around noon, or as soon as the computer is on after that. No window, no admin rights.
   The commands are plain and readable, and names and paths travel in the environment, so security software can judge them. */
function powershell(script, values) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; " + script + '; exit 0'], { encoding: 'utf8', windowsHide: true, env: Object.assign({}, process.env, values) });
  if (r.status !== 0) throw new Error('Windows 任务计划没有设好（' + ((r.stderr || r.stdout || '').trim().split(/\r?\n/)[0] || '没有给出原因') + '）。如果 360 等安全软件弹出提示，请选“允许”，然后再双击一次。');
  return r.stdout.trim();
}
const taskValues = (node, script) => ({ SF_TASK: TASK, SF_ABOUT: '每天核对一次旧金山市政府网站上的资料，有变化就更新 SF Neighbor 网站。', SF_ARGS: '--headless "' + node + '" "' + script + '"', SF_DIR: path.dirname(path.dirname(script)) });
const TASK_SCRIPT = "$a = New-ScheduledTaskAction -Execute ($env:SystemRoot + '\\System32\\conhost.exe') -Argument $env:SF_ARGS -WorkingDirectory $env:SF_DIR; "
  + "$t = New-ScheduledTaskTrigger -Daily -At '12:10'; $t.StartBoundary = (Get-Date).ToString('yyyy-MM-dd') + 'T12:10:00'; " // Local time all year round.
  + '$s = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RunOnlyIfNetworkAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10); ';
async function setup(repo) {
  await repo.fetchLatest();
  console.log('第 1 步，共 3 步：登录 GitHub\n如果弹出登录窗口，请选 “Sign in with your browser”，再在浏览器里点 “Authorize”。\n登录信息由 Windows 保管，这个工具看不到。\n');
  try { repo.raw(['push', '--dry-run', '--quiet', 'origin', 'origin/main:refs/heads/main'], { stdio: 'inherit' }); } catch (_) { throw new Error('GitHub 没有登录成功，没有设置每日补查。可以再双击一次重试。'); }
  console.log('GitHub 登录正常。\n\n第 2 步：设成每天自动运行\n如果 360 等安全软件问要不要允许，请选“允许”。');
  const values = taskValues(process.execPath, __filename);
  powershell(TASK_SCRIPT + 'Register-ScheduledTask -TaskName $env:SF_TASK -Description $env:SF_ABOUT -Action $a -Trigger $t -Settings $s -Force | Out-Null', values);
  // Read it back: security software can drop a new task without an error.
  const next = powershell("$n = (Get-ScheduledTask -TaskName $env:SF_TASK | Get-ScheduledTaskInfo).NextRunTime; if ($n) { $n.ToString('yyyy-MM-dd HH:mm') }", values);
  say('已开启每日补查：每天中午 12:10 自动运行；那时没开机，就在下次开机后补上。' + (next ? '下一次：' + next + '。' : ''));
  console.log('\n第 3 步：现在先核对一次，大约 20 秒……');
  await check(repo, 1);
  console.log('\n全部完成，可以关掉这个窗口。以后每次的结果都记在“补查记录.txt”。');
}
function remove() {
  powershell('$t = Get-ScheduledTask -TaskName $env:SF_TASK -ErrorAction SilentlyContinue; if ($t) { Unregister-ScheduledTask -TaskName $env:SF_TASK -Confirm:$false }', { SF_TASK: TASK });
  say('已关闭每日补查。GitHub 上的每天自动核查不受影响，仍会照常运行。');
}
module.exports = { toUpload, pushProblem, taskValues, TASK_SCRIPT, powershell };
if (require.main === module) (async () => {
  if (has('--remove')) return remove();
  const repo = Git.open(path.resolve(arg('--clone') || Git.CLONE));
  return has('--setup') ? setup(repo) : check(repo, 1);
})().catch(e => { say('没有完成：' + e.message); process.exitCode = 1; });
