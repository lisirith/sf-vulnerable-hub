'use strict';
// Keeps one GitHub issue open while something needs a person, and closes it when nothing does.
// GitHub emails the repository owner when the issue opens or gets a comment, so a comment is added
// only when the list changes, not every day.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const TITLE = '【自动核查】有资料需要人工确认';
const API = process.env.GITHUB_API_URL || 'https://api.github.com', REPO = process.env.GITHUB_REPOSITORY, TOKEN = process.env.GITHUB_TOKEN;
const clean = s => String(s).replace(/\s+/g, ' ').replace(/https?:\/\//gi, '').replace(/[<>]/g, ' ').replace(/@/g, '(at)').replace(/([[\]|`*_#])/g, '\\$1').slice(0, 400);
const KIND = { mass: '需要先处理', gone: '页面或地点消失', fact: '电话、地址或时间对不上', note: '说明文字可能过时', list: '官方列表读不懂', new: '新增但没有自动加入', notice: '疑似临时关闭', translate: '需要翻译', unread: '长期没有核对成功' };
const HINT = { unread: 'sf.gov 不让 GitHub 的服务器读取，要由你的电脑补查：双击项目文件夹里的“开启每日补查.cmd”，或在 Claude 里说“核对网站资料”。其他网站多半是官网暂时打不开。' };

function compose(report) {
  const items = report.review.slice().sort((a, b) => (a.kind + a.id < b.kind + b.id ? -1 : 1));
  const key = crypto.createHash('sha256').update(items.map(i => i.id + '|' + i.kind + '|' + i.what).join('\n')).digest('hex').slice(0, 16);
  const groups = Object.keys(KIND).map(k => [k, items.filter(i => i.kind === k)]).filter(([, l]) => l.length);
  const body = ['每天的自动核查发现下面 ' + items.length + ' 项它不能自己决定。已发布的内容没有被乱改；对不上的地点，网站上会提示“出发前请先致电”。', '', ...groups.flatMap(([k, l]) => ['### ' + KIND[k], ...(HINT[k] ? [HINT[k], ''] : []), ...l.map(i => '- **' + clean(i.name) + '**：' + clean(i.what) + '（[官网](' + i.url + ')，编号 `' + i.id.replace(/[^a-z0-9-]/g, '') + '`）'), '']), '处理方法：在 Claude 里说“处理网站的待确认资料”，或照 `121121/README.md` 的“待确认”一节操作。全部确认后，这个 issue 会自动关闭。', '', '<!-- items:' + key + ' -->'].join('\n');
  return { items, key, body };
}
async function sync(report, call) {
  const { items, key, body } = compose(report);
  const open = (await call('GET', '/issues?state=open&per_page=100')).filter(i => i.title === TITLE && !i.pull_request)[0];
  if (!items.length) {
    if (!open) return 'nothing to report';
    await call('POST', '/issues/' + open.number + '/comments', { body: '这次核查全部通过，自动关闭。' });
    await call('PATCH', '/issues/' + open.number, { state: 'closed' }); return 'closed #' + open.number;
  }
  if (!open) { const made = await call('POST', '/issues', { title: TITLE, body }); return 'opened #' + made.number; }
  if (String(open.body).includes('items:' + key)) return 'unchanged #' + open.number;
  await call('PATCH', '/issues/' + open.number, { body });
  await call('POST', '/issues/' + open.number + '/comments', { body: '待确认的内容有变化，现在共 ' + items.length + ' 项，见最上面的列表。' });
  return 'updated #' + open.number;
}
async function github(method, route, payload) {
  const res = await fetch(API + '/repos/' + REPO + route, { method, headers: { Authorization: 'Bearer ' + TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'sf-neighbor-auto-update' }, body: payload ? JSON.stringify(payload) : undefined, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error('GitHub ' + method + ' ' + route + ' -> ' + res.status);
  return res.status === 204 ? null : res.json();
}
module.exports = { compose, sync, TITLE };
if (require.main === module) {
  const report = JSON.parse(fs.readFileSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'sf-neighbor-report.json'), 'utf8'));
  if (!TOKEN || !REPO) { console.log(compose(report).body); console.log('（没有 GitHub 权限，只显示内容）'); } else sync(report, github).then(r => console.log(r), e => { console.error(e.message); process.exitCode = 1; });
}
