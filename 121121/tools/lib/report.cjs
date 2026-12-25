'use strict';
// Turns the outcome of a check into the public log, a commit message and the list of open questions.
const FIELD = { phone: '电话', hours: '时间', address: '地址', note: '资格说明', notice: '临时通知', added: '新增', removed: '移除', shelter: '收容信息', list: '列表' };
const TITLE = '# 自动更新记录\n\n由每天的自动核查写入，最新的在最上面。每条都附官网来源。\n';
const oneLine = s => String(s).replace(/\s+/g, ' ').replace(/[<>[\]|`*_]/g, ' ').replace(/@/g, '(at)').slice(0, 260);
const hostOf = url => new URL(url).host.replace(/^www\./, '');
const describe = c => oneLine(c.name) + ' · ' + (FIELD[c.field] || c.field) + '：' + oneLine(c.from) + ' → ' + oneLine(c.to);

/* Adds today's changes to UPDATES.md. Newest first; keeps about two years of ordinary updates. */
function addToLog(old, changes, today) {
  const rows = changes.map(c => '- **' + oneLine(c.name) + '** · ' + (FIELD[c.field] || c.field) + '：' + oneLine(c.from) + ' → ' + oneLine(c.to) + '（[官网](' + c.url + ')）').join('\n');
  const blocks = String(old || '').replace(/\r\n/g, '\n').replace(TITLE, '').split(/\n(?=## \d{4}-)/).map(b => b.trim()).filter(Boolean), same = blocks[0] && blocks[0].startsWith('## ' + today);
  if (same) blocks[0] += '\n' + rows; else blocks.unshift('## ' + today + '\n\n' + rows);
  return TITLE + '\n' + blocks.slice(0, 200).join('\n\n') + '\n';
}
function commitMessage(result, today, who) {
  const n = result.changes.length, name = who || 'Auto';
  const head = n ? name + ' update ' + today + ': ' + n + (n === 1 ? ' change' : ' changes') : result.flags.length ? name + ' update ' + today + ': review flags' : name + ' check ' + today + ': ' + result.confirmed + ' of ' + result.total + ' places confirmed';
  return head + '\n\n' + result.changes.slice(0, 30).map(c => '- ' + oneLine(c.name) + ' / ' + c.field + ': ' + oneLine(c.to)).join('\n') + '\n';
}
/* Unread pages in one line, counted per website. */
function perSite(unread) {
  const by = new Map(); unread.forEach(u => { const k = hostOf(u.url) + '（' + u.why + '）'; by.set(k, (by.get(k) || 0) + 1); });
  return [...by].map(([k, n]) => k + (n > 1 ? ' ' + n + ' 页' : '')).join('、');
}
/* Questions the owner's computer raised about websites this run could not read. They stay open until someone looks again. */
function stillOpen(home, result) {
  const closed = new Set(result.unread.map(u => hostOf(u.url)));
  return ((home && home.review) || []).filter(x => closed.has(hostOf(x.url)));
}
module.exports = { FIELD, oneLine, hostOf, describe, addToLog, commitMessage, perSite, stillOpen };
