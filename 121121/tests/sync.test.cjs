'use strict';
// Plays through updates from both sides in throwaway repositories: the owner works on this project, the daily job
// and the owner's scheduled check work on GitHub's copy. None of them may lose what another one did.
const { describe, it } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { fixture, rawFood, gitPath, sandbox, run } = require('./helpers.cjs'), Home = require('../tools/home-check.cjs'), C = require('../js/core.js');
const PAGES = fixture('official-pages.json'), DIR = fixture('directory.json');

describe('Working from two sides', { concurrency: true, skip: !gitPath && 'Git is not installed' }, () => {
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

  it('a change only the owner’s computer can see reaches the website', () => sandbox(async s => {
    const swords = DIR.data.resources.find(r => r.id === 'ap-swords').sources[0].url, pages = structuredClone(PAGES); pages[swords].page.contact[0].value.phone[0].value.phone_number = '628-555-0199';
    const web = (name, more) => { const f = path.join(s.work, name + '.json'); fs.writeFileSync(f, JSON.stringify(Object.assign({ pages, food: rawFood(DIR.foodbank.places, DIR.foodbank.generated), foodSource: DIR.foodbank.source }, more))); return { SF_TEST_WEB: f, SF_TEST_PAUSE: '1' }; };
    const tool = (dir, name, env, ...a) => run(process.execPath, ['--require', path.join(__dirname, 'helpers.cjs'), path.join(dir, 'tools', name), '--today', '2026-12-25', ...a], env);
    const github = () => s.git(s.clone, 'ls-remote', 'origin', 'refs/heads/main'), before = await github(), stay = await s.git(s.clone, 'rev-parse', 'HEAD'), here = web('here'), cloud = Object.assign(web('cloud', { wall: true }), { RUNNER_TEMP: s.work, GITHUB_OUTPUT: path.join(s.work, 'output.txt') });
    const inCloud = () => tool(s.source, 'auto-update.cjs', cloud, '--repo', s.job), output = () => fs.readFileSync(cloud.GITHUB_OUTPUT, 'utf8').trim().split('\n').pop();

    // GitHub's servers meet the bot check: nothing changes, nothing is published.
    await s.pull(); let r = await inCloud(); assert.equal(r.code, 0, r.out); assert.match(r.out, /人工验证（HTTP 202）/); assert.equal(output(), 'publish=false'); assert.equal(await s.git(s.job, 'status', '--porcelain'), '');

    // This computer sees the new number and uploads the data, without touching the clone's files or branch.
    r = await tool(s.home, 'home-check.cjs', here, '--clone', s.clone); assert.equal(r.code, 0, r.out); assert.match(r.out, /已上传，更新 1 处/); assert.notEqual(await github(), before);
    assert.equal(await s.git(s.clone, 'status', '--porcelain'), ''); assert.equal(await s.git(s.clone, 'rev-parse', 'HEAD'), stay); assert.match(fs.readFileSync(path.join(s.home, '补查记录.txt'), 'utf8'), /Swords to Plowshares/);
    assert.equal(await s.git(s.clone, 'show', '--format=%an', '--name-only', 'origin/main'), ['SF Neighbor home check', '', '121121/UPDATES.md', '121121/data/auto-state.json', '121121/data/resources.json'].join('\n'));

    // The upload makes GitHub rebuild the site, although it still cannot read the city's page itself.
    await s.pull(); assert.equal(s.place(s.source, 'ap-swords').phone, '6285550199'); r = await inCloud(); assert.equal(r.code, 0, r.out); assert.equal(output(), 'publish=true');
    assert(fs.readFileSync(path.join(s.job, 'index.html'), 'utf8').includes('"phone":"6285550199"')); assert(fs.readFileSync(path.join(s.job, 'plain-zh.html'), 'utf8').includes(C.formatPhone('6285550199'))); assert(!('pending' in JSON.parse(fs.readFileSync(path.join(s.source, 'data/auto-state.json'), 'utf8'))));
    await s.bot('Auto check'); r = await inCloud(); assert.equal(output(), 'publish=false', 'only once');

    // A second look the same day has nothing to add, and the owner's next sync brings everything home.
    const now = await github(); r = await tool(s.home, 'home-check.cjs', here, '--clone', s.clone); assert.match(r.out, /不用上传/); assert.equal(await github(), now);
    r = await s.sync(); assert.equal(r.code, 0, r.out); assert.equal(s.place(s.home, 'ap-swords').phone, '6285550199'); assert(!fs.existsSync(path.join(s.published, '补查记录.txt')), 'the log stays on this computer');

    // While the tool here is being changed, the scheduled check waits.
    fs.appendFileSync(path.join(s.home, 'tools/lib/check.cjs'), '\n// half finished\n'); r = await tool(s.home, 'home-check.cjs', here, '--clone', s.clone); assert.match(r.out, /跳过/); assert.equal(await github(), now);
    // An upload that lost a race is recognized, so it starts again from the newest version.
    await s.robot('glide', x => { x.name = 'GLIDE!'; }); const late = await run(gitPath, ['-C', s.clone, 'push', '--quiet', 'origin', stay + '~1:refs/heads/main']); assert.notEqual(late.code, 0); assert.equal(Home.pushProblem(late.out), 'moved', late.out);
  }, home => { const put = (n, v, i) => fs.writeFileSync(path.join(home, 'data', n), JSON.stringify(v, null, i) + '\n'); put('resources.json', DIR.data, 1); put('foodbank.json', DIR.foodbank); put('auto-state.json', DIR.state, 1); }));
});
