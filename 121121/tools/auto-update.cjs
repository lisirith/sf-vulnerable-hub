'use strict';
// Re-checks the directory against the official pages, updates what changed and rebuilds the site.
// GitHub runs it every day (automation/auto-update.yml). By hand:
//   node tools/auto-update.cjs --check          only show what would change
//   node tools/auto-update.cjs                  update data/ and rebuild the site
//   node tools/auto-update.cjs --accept a,b     a person has reviewed these places; stop asking about them
//   node tools/auto-update.cjs --force          publish even when unusually many things changed at once
//   node tools/auto-update.cjs --repo DIR       also copy the finished site to the root of that repository
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const C = require('../js/core.js'), S = require('./lib/sources.cjs'), G = require('./lib/geo.cjs');
const { run } = require('./lib/check.cjs');
const root = path.resolve(__dirname, '..'), file = p => path.join(root, p);
const has = name => process.argv.includes(name), arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const read = (p, fallback) => { try { return JSON.parse(fs.readFileSync(file(p), 'utf8')); } catch (e) { if (fallback !== undefined && e.code === 'ENOENT') return fallback; throw e; } };
const save = (p, value, indent) => fs.writeFileSync(file(p), JSON.stringify(value, null, indent) + '\n');
const FIELD = { phone: '电话', hours: '时间', address: '地址', note: '资格说明', notice: '临时通知', added: '新增', removed: '移除', shelter: '收容信息', list: '列表' };
const perSite = unread => { const by = new Map(); unread.forEach(u => { const k = new URL(u.url).host.replace(/^www\./, '') + '（' + u.why + '）'; by.set(k, (by.get(k) || 0) + 1); }); return [...by].map(([k, n]) => k + (n > 1 ? ' ' + n + ' 页' : '')).join('、'); };
const oneLine = s => String(s).replace(/\s+/g, ' ').replace(/[<>[\]|`*_]/g, ' ').replace(/@/g, '(at)').slice(0, 260);

function logChanges(changes, today) { // Newest first; keeps about two years of ordinary updates.
  const title = '# 自动更新记录\n\n由每天的自动核查写入，最新的在最上面。每条都附官网来源。\n';
  let old = ''; try { old = fs.readFileSync(file('UPDATES.md'), 'utf8').replace(title, ''); } catch (_) { /* first run */ }
  const rows = changes.map(c => '- **' + oneLine(c.name) + '** · ' + (FIELD[c.field] || c.field) + '：' + oneLine(c.from) + ' → ' + oneLine(c.to) + '（[官网](' + c.url + ')）').join('\n');
  const blocks = old.split(/\n(?=## \d{4}-)/).map(b => b.trim()).filter(Boolean), same = blocks[0] && blocks[0].startsWith('## ' + today);
  if (same) blocks[0] += '\n' + rows; else blocks.unshift('## ' + today + '\n\n' + rows);
  fs.writeFileSync(file('UPDATES.md'), title + '\n' + blocks.slice(0, 200).join('\n\n') + '\n');
}
function commitMessage(result, today) {
  const n = result.changes.length;
  const head = n ? 'Auto update ' + today + ': ' + n + (n === 1 ? ' change' : ' changes') : result.flags.length ? 'Auto update ' + today + ': review flags' : 'Auto check ' + today + ': ' + result.confirmed + ' of ' + result.total + ' places confirmed';
  return head + '\n\n' + result.changes.slice(0, 30).map(c => '- ' + oneLine(c.name) + ' / ' + c.field + ': ' + oneLine(c.to)).join('\n') + '\n';
}

(async () => {
  const today = arg('--today') || C.sfNow().date, data = read('data/resources.json'), foodbank = read('data/foodbank.json'), state = Object.assign({ prints: {}, titles: {}, todo: {} }, read('data/auto-state.json', {}));
  const accepted = (arg('--accept') || '').split(',').filter(Boolean);
  accepted.forEach(id => { [state.prints, state.titles, state.todo].forEach(list => delete list[id]); const r = data.resources.find(x => x.id === id); if (!r) throw new Error('没有这个编号：' + id); delete r.unconfirmed; });
  const reader = S.makeReader(), started = Date.now();
  const result = await run({ data, foodbank, state, today, force: has('--force'), reader, geocode: G.fromEAS, crossing: G.fromIntersection });
  if (accepted.length) result.publish = true;

  console.log('核对了 ' + result.total + ' 条资料，' + result.confirmed + ' 条确认无误，用时 ' + Math.round((Date.now() - started) / 1000) + ' 秒。');
  result.changes.forEach(c => console.log('更新  ' + c.name + ' · ' + (FIELD[c.field] || c.field) + '：' + oneLine(c.from) + ' → ' + oneLine(c.to)));
  result.review.forEach(r => console.log('待确认  ' + r.name + '：' + r.what));
  result.unread.forEach(u => console.log('读不到  ' + u.url + '（' + u.why + '）'));
  result.notes.forEach(n => console.log('注意  ' + n));
  if (!result.changes.length) console.log('没有需要更新的内容。');
  // Shown on the run's page on GitHub.
  if (process.env.GITHUB_ACTIONS) console.log('::notice title=自动核查 ' + today + '::' + oneLine(result.total + ' 条资料，' + result.confirmed + ' 条确认无误，更新 ' + result.changes.length + ' 处，待确认 ' + result.review.length + ' 项。' + (result.unread.length ? '读不到：' + perSite(result.unread) : '')));
  const report = { today, publish: result.publish, total: result.total, confirmed: result.confirmed, changes: result.changes, held: result.held, review: result.review, unread: result.unread };
  const temp = process.env.RUNNER_TEMP || os.tmpdir();
  fs.writeFileSync(path.join(temp, 'sf-neighbor-report.json'), JSON.stringify(report, null, 1));
  if (has('--check')) return;

  if (result.publish) {
    save('data/resources.json', result.data, 1); save('data/auto-state.json', result.state, 1);
    fs.writeFileSync(file('data/foodbank.json'), JSON.stringify(result.foodbank) + '\n');
    if (result.changes.length) logChanges(result.changes, today);
    fs.mkdirSync(file('qa'), { recursive: true }); save('qa/auto-report.json', report, 1);
    require('./package.cjs');
    const repo = arg('--repo');
    if (repo) require('./lib/publish.cjs').copySite(file('dist'), path.resolve(repo));
    fs.writeFileSync(path.join(temp, 'sf-neighbor-commit.txt'), commitMessage(result, today));
  } else console.log('距离上次发布不到一周，而且没有变化，这次不提交。');
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'publish=' + result.publish + '\n');
})().catch(e => { console.error(e); process.exitCode = 1; });
