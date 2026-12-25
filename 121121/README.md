# SF Neighbor · 旧金山社区资源指南

帮助无家可归者在手机上找到 Food Bank、免费餐食、收容所、淋浴、厕所、诊所和住房援助，并能导航过去。纯静态网站，无需账号、无需后端、无需任何 API key。默认随手机语言显示英文、西班牙语或中文。

线上网站：https://sf-vulnerable-hub.vercel.app 。资料由机器人**每天自动核对和更新**，最近的改动见 [UPDATES.md](UPDATES.md)。

## 每天的自动更新

GitHub 每天清晨 5:23（夏令时 6:23）自动运行一次，不需要开电脑，也不花钱：

1. 读取官方页面：Food Bank 官方数据、人类服务局、Public Works 和各机构官网。市政府网站 sf.gov 要靠电脑补查，见下面。
2. 逐条比对电话、地址、开放时间、资格说明、临时关闭通知，以及天气收容和冬季收容。
3. 有变化就改资料、重建网站、跑测试，通过后提交到 GitHub，Vercel 随即更新网站，最后确认线上已经是新版本。
4. 没有变化时不提交；但至少每 6 天更新一次核查日期。

它按下面的规则决定能不能自己改：

| 情况 | 怎么做 |
| --- | --- |
| 官网读不到（超时、要求人工验证） | 不改动，也不绕过验证。21 天没有核对成功就提醒人；满 30 天，这条资料会提示访客出发前先致电。 |
| 官网内容和网站一致 | 更新这条资料的核查日期。 |
| 官网有新的、合理的内容 | 自动更新，并记入 `UPDATES.md`。新地址必须能在市政府地址库里查到。 |
| 官网读到了，但找不到原来的内容 | 保留原内容，网站上提示“出发前请先致电”，并提醒人确认。 |
| 从官方列表消失 | 先提示，3 天后仍然没有才移除。 |
| 一次有 10 处以上电话、地址或时间同时变化 | 很可能是读错了，全部不发布，提醒人确认。 |

另外，使用者打开 Food Bank 分类时，网页会直接读取 Food Bank 当时的官方数据，不用等每天的更新。

收容所的床位和食物余量没有任何公开的实时数据，所以页面只显示公布信息，并明确说明这一点。家暴庇护所地址保密，只显示热线，不显示地图标记。

### 市政府网站由电脑补查

sf.gov 会要求 GitHub 的服务器做人工验证，所以云端读不到它，但普通电脑可以正常打开。约四成资料（收容所、住房接入点、诊所和部分热线）只能由电脑核对。

双击 **`开启每日补查.cmd`**，在弹出的窗口登录一次 GitHub；如果 360 等安全软件询问，选“允许”。以后这台电脑每天中午 12:10 自动核对一次，不会弹出窗口；那时没开机，就在下次开机后补上。它只上传资料，重建、测试和发布仍由 GitHub 完成。结果记在 `补查记录.txt`。想停用就双击 `关闭每日补查.cmd`。

不开启也可以：每两三周手动做一次，运行 `node tools/auto-update.cjs` 和 `node tools/sync-repo.cjs`，然后在 GitHub Desktop 提交并 Push。

### 手动运行一次

在 GitHub 打开仓库 → **Actions** → **Auto update** → **Run workflow**。勾选 *Publish even if…* 会放行被“变化太多”拦下的更新，只在看过内容、确认没有读错后使用。

### 待确认

机器人不能决定的内容会开一个 GitHub issue，标题是“【自动核查】有资料需要人工确认”，GitHub 会发邮件通知。全部解决后它会自动关闭。处理方法：

1. 打开 issue 里的官网链接，看实际内容。
2. 在 `data/resources.json` 改资料（说明文字要改英、西、中三种语言）。如果只是官网换了说法，内容没变，就改 `tools/lib/sources.cjs` 里这个编号的 `says`。
3. 运行 `node tools/auto-update.cjs --accept 编号`，表示已经看过。
4. 运行 `node tools/sync-repo.cjs`，在 GitHub Desktop 提交并 Push。

## 在电脑上打开

双击 **`启动预览.cmd`**，然后使用 `http://127.0.0.1:4173`。也可以运行 `node tools/serve.cjs`。手机 GPS 必须通过 HTTPS 才能使用，请直接用线上网站试。

## 修改网站

1. 界面模板在 `src/index.html`，样式在 `css/site.css`，主逻辑在 `js/app.js`，地图导航在 `js/nav.js`，文案和共用函数在 `js/core.js`。
2. 新增地点：写进 `data/resources.json`，运行 `node tools/geocode.cjs` 补坐标，并在 `tools/lib/sources.cjs` 的 `RULES` 里写明怎么核对，否则测试会失败。
3. 运行 `node tools/auto-update.cjs --check` 只看会改什么；去掉 `--check` 会更新资料并重建网站。
4. 运行 `npm test`、`npm run test:smoke`；改了 `tools/` 里的同步或补查时再运行 `npm run test:sync`；有 Playwright 时再运行 `npm run test:ui`。`npm run test:live` 会真实访问地图和路线服务，只在需要时用。
5. 运行 `node tools/sync-repo.cjs`，然后在 GitHub Desktop 提交并 Push。

`sync-repo.cjs` 会先取回机器人在 GitHub 上做的更新，再把成品放到仓库根目录、源码放到 `121121/`、定时任务放到 `.github/workflows/`。同一个资料文件两边都改过时它会停下来，不会互相覆盖。

## 发布

仓库 `lisirith/sf-vulnerable-hub` 的 `main` 分支自动部署到 Vercel，本机克隆在 `文档\GitHub\sf-vulnerable-hub`。

- GitHub Desktop 提示 `Could not resolve host: github.com` 时，关掉加速器再推送。
- **仓库要保持公开。** 免费的 GitHub 定时任务和 Vercel 免费版都要求这一点；改成私有后，机器人的提交会被 Vercel 拦下。
- 不要删除根目录的 `googlec61804f1f8ef0124.html`，它是 Google Search Console 的验证文件。`sitemap.xml` 会告诉 Google 资料最近一次变化的日期。
- `contactEmail` 不能留空。FOSSGIS 路线服务要求网站公开联系邮箱，留空时站内步行导航会自动关闭。
- 连续 60 天没有任何提交时，GitHub 会停用定时任务。机器人至少每 6 天提交一次，所以正常情况下不会发生。如果网站出现“超过 30 天未核查”的提示，说明它停了，到 Actions 页面重新启用即可。

## 免费服务的限制

- 地图图块：[OpenStreetMap 图块政策](https://operations.osmfoundation.org/policies/tiles/)，不保证可用，禁止预下载和离线缓存。
- 路线：[FOSSGIS Valhalla](https://fossgis.de/arbeitsgruppen/osm-server/nutzungsbedingungen/)，每秒最多 1 次请求，禁止高流量网站使用，随时可能停止。
- 访问量明显增加时，需要换成自建或付费服务。地址都集中在 `js/nav.js` 开头两行。列表、电话和 Google 地图都不依赖这两项服务。
- 坐标：街道地址来自市政 [EAS 地址库](https://data.sfgov.org/d/ramy-di5m)，路口和广场来自 OpenStreetMap，记录在 `data/geocoding.json`。

## 手机性能

为旧手机和有限流量设计：不用外部字体和图片，首屏不连接第三方，地图库和底图按需加载，地图标记用单一 canvas 绘制，列表每次渲染 25 条，导航时页面隐藏就停止 GPS。访问过一次后可离线重新打开目录。没有 JavaScript 或非常老的手机可用纯文字版。

测试记录在 `qa/`。模拟结果不等于真机表现。

第三方许可：`vendor/leaflet/LICENSE`。地图数据和路线 © OpenStreetMap contributors，ODbL。
