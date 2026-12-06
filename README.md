# Manuscript Tracker — 投稿状态追踪（Edge/Chrome 插件）

一个本地化的期刊投稿状态追踪工具，**追踪数量不限**，全部数据只存在你自己的浏览器里。

支持 Editorial Manager、ScholarOne Manuscripts、Wiley Research Exchange、Springer Nature Snapp、Nature MTS、BMC、Frontiers、MDPI Susy 等投稿系统；其他系统可用「扫描当前页面」手动识别。

A local-first browser extension (Manifest V3, Edge/Chrome) that tracks unlimited journal manuscript submissions — stages, progress timeline, history, notes and desktop notifications. All data stays in your browser.

## 安装

见下方「安装（以 Edge 为例，Chrome 同理）」。**无需构建步骤**：下载本仓库后直接以「加载解压缩的扩展」载入即可。

## 支持的投稿系统

| 出版社 | 投稿系统 | 识别方式 | 后台自动检查 |
| --- | --- | --- | --- |
| 各出版社通用 | Editorial Manager（Elsevier、Springer、Wiley、Lippincott、PLOS 等大量期刊） | 页面表格 | ✅ 支持 |
| 各出版社通用 | ScholarOne Manuscripts（Wiley、SAGE、IEEE、Taylor & Francis、Cambridge、OUP 等） | 页面表格 | ✅ 支持 |
| Wiley | Research Exchange Submission（wiley.atyponrex.com；IEEE Author Portal 等同域名的系统一并支持） | 接口 JSON + 页面表格 | ⚠️¹ 可开启深度刷新 |
| Springer Nature | Snapp（submission.springernature.com；snapp.springernature.com 登录入口同样支持） | 页面卡片解析 + 接口 JSON | ⚠️¹ 可开启深度刷新 |
| Springer Nature | Nature 系期刊 MTS（mts-xxx.nature.com，eJournalPress） | 页面表格 | ✅ 支持 |
| Springer Nature (BMC) | BMC Submission System（submission.biomedcentral.com） | 接口 JSON + 页面表格 | ⚠️¹ 可开启深度刷新 |
| Frontiers | frontiersin.org 投稿/作者中心 | 接口 JSON + 页面表格 | ⚠️¹ 可开启深度刷新 |
| MDPI | Susy（susy.mdpi.com） | 接口 JSON + 页面表格 | ⚠️¹ 可开启深度刷新 |
| 其他系统 | 任意网站 | 弹窗「扫描当前页面」手动识别（表格 + JSON） | 视页面类型而定 |

¹ 单页应用类系统（表格由 JS 动态渲染）的轻量后台检查依赖能捕获到其 JSON 接口且接口允许 Cookie 直接访问；若不行，可在设置中开启 **「动态页面深度刷新」**：插件会按所选周期（默认每 6 小时）在后台标签页打开稿件页，用你的真实登录态渲染页面完成识别后自动关闭（每轮最多 5 个页面）。该方案借鉴了 [IEEE-ScholarOne-Status-Monitor](https://github.com/fdgdws/IEEE-ScholarOne-Status-Monitor) 的持久浏览器思路，是目前覆盖动态页面最可靠的方式；任务栏会短暂出现新标签属正常现象。

## 功能

- **自动识别**：登录投稿系统并打开稿件列表页后自动解析（稿件号、标题、投稿日期、当前状态），无需手动录入。单页应用会监听 DOM 变化和页面路由切换，动态渲染的列表也能识别。
- **不限数量**：识别到多少篇就存多少篇，没有条数限制。
- **状态变化通知**：定时（默认 30 分钟，可在设置中调整）在后台重新检查。同一状态页或接口在一次批量检查中只请求一次。通知显示稿件变化前后的状态。
- **微信推送（可选）**：支持 Server酱 / PushPlus / 企业微信应用三种渠道，状态变化推送到手机微信。
- **数据面板**：弹窗点「面板」或设置页进入（独立标签页），参照进度管理工具的体验设计：
  - 统计卡片：追踪稿件数（不限量）、投稿来源数、上次查看以来的新变化数；
  - 每篇稿件一条**进度轨道**：Submitted → Technical Check → With Editor → Under Review → Decision → Revision → Accepted → Published，已完成的实心、当前的高亮并标注站点日期，终局（拒稿/撤稿）以红色徽标显示；
  - **当前阶段已 N 天**：按插件首次观察到当前阶段的时间计算。同一阶段的文案变化不会让计时归零，站点日期单独显示；
  - **修正状态**：可对本篇当前原始状态指定阶段，也可勾选"以后相同状态文本都归为所选阶段"保存为规则。站点更新原始状态后，本篇恢复按规则和阶段模型归类；
  - **备注**：记录"已写信催编辑、计划何时再问"等，自动保存；
  - 阶段筛选、隐藏/取消隐藏、删除（带确认与墓碑）、状态历史、打开投稿页、单篇检查。
- **弹窗面板**：工具栏图标即时查看全部稿件，按阶段着色，可单篇或全部手动检查、查看状态历史。
- **导入 / 导出**：JSON 备份包含稿件、历史、备注、删除记录、阶段规则和检查设置，支持旧版稿件备份。导入会更新匹配的稿件，保留本机其他稿件。

## 安装（以 Edge 为例，Chrome 同理）

1. 打开 `edge://extensions/`（Chrome 为 `chrome://extensions/`）。
2. 打开左下角「**开发人员模式**」开关。
3. 点「**加载解压缩的扩展**」，选择本文件夹（`manuscript-tracker`）。
4. 工具栏出现 "MT" 图标即安装成功。需要 Edge/Chrome 111 以上（单页应用支持用到了 MAIN world 内容脚本，近两年的浏览器都满足）。

## 使用方法

1. 在浏览器里正常登录期刊投稿系统，进入作者中心的稿件状态列表页（Frontiers 为 `/submission/submit` 登录后的仪表盘）。
2. 页面加载后稿件会被自动识别入库；再次点击插件图标即可看到。
3. 之后不用开着期刊页面，插件会按设定间隔在后台自动检查。条目上的检查提示会显示访问失败、解析失败或未找到稿件等原因，可据此打开期刊页面检查。

手动扫描和后台检查会跳过登录、注册及重置密码页面。升级后，带有账户控件编号和页面提示等组合特征的旧版误识别条目会移出稿件列表，原始记录保存在本地扩展存储的 `ignoredPageRecords` 中。

## 目录结构

| 文件 | 作用 |
| --- | --- |
| `manifest.json` | MV3 配置：权限、内容脚本匹配域 |
| `stages.js` | 统一阶段模型：8 段进度轨道 + 终局，阶段判定规则、里程碑后继表（全环境共用） |
| `parse.js` | 通用解析器：HTML 表格 + 页面卡片/正文 + JSON 接口三种策略（内容脚本与后台共用） |
| `report.js` | 站点规则（哪些页面允许自动识别）、期刊名识别、扫描上报 |
| `detector.js` | 扫描调度：页面加载、DOM 变化监听、SPA 路由轮询 |
| `spa-hook.js` | MAIN world 脚本：钩住 fetch/XHR，捕获投稿系统的 JSON 接口响应 |
| `spa-bridge.js` | 隔离世界桥：接收接口响应、提取稿件、上报后台 |
| `scan-inject.js` | 弹窗「扫描当前页面」的注入入口（跳过站点限制） |
| `background.js` | Service Worker：存储、变更检测、定时检查（JSON/HTML 双通道）、通知 |
| `refresh.js` / `offscreen.html/js` | 后台请求与去重，以及独立文档中的 HTML 解析 |
| `records.js` / `backup.js` | 稿件身份匹配、删除记录和备份校验 |
| `popup.html/css/js` | 弹窗面板 |
| `dashboard.html/css/js` | 数据面板（独立标签页）：进度轨道、统计、阶段修正、备注、隐藏 |
| `options.html/js` | 设置页（检查间隔、通知、清空数据） |

## 隐私

不包含任何统计、上报或远程代码；所有请求都直接发往期刊网站本身，数据仅写入 `chrome.storage.local`。

## 已知限制

- 后台自动检查依赖期刊网站的会话 Cookie，登录过期后需要重新登录。
- 单页应用类系统（Wiley REX / Snapp / BMC / Frontiers / MDPI）若接口需要动态令牌，后台刷新可能失败，此时打开页面即会自动更新。
- 同一账号如果你也是审稿人，作者仪表盘之外的稿件列表可能被一并收录，手动删除即可（删除后有墓碑，不会再自动加入）。
- 个别系统若用特殊布局且接口拿不到，可用「扫描当前页面」重试；仍不行欢迎反馈，可以针对性补充解析规则。

## 排错：某篇稿件没被识别或状态不更新？

1. **更新扩展后点一次 ↻ 即可**：扩展会在更新后自动把最新脚本注入所有已打开的投稿系统标签页（v1.3.3 起）。之前的版本需要手动 F5 甚至卸载重装，现已修复。
   ⚠️ **卸载重装会清空全部本地数据**（稿件、历史、备注、阶段规则）。升级前如遇异常，先在弹窗里「导出」备份。
2. **刷新稿件页面（F5）**：单页应用（Snapp、Wiley REX 等）的稿件数据来自页面加载时的接口请求，接口钩子必须在页面加载前就位才能捕获。所以：刷新扩展 → 刷新页面，是最有效的组合。
3. **点弹窗「扫描当前页面」**：对表格布局的页面立即有效；对单页应用还会补装接口钩子，之后你在站内切换页面产生的请求会被捕获。
4. **详情页 vs 列表页**：稿件详情页可能是卡片/文字布局（无表格），优先刷新让接口捕获生效；列表页通常更容易识别。
5. **状态卡在旧阶段不动**：Snapp 的「目前进展」/ "Progress so far" 显示已到达的步骤。插件优先使用已标记的当前步骤，没有标记时使用最后一项。切换中英文显示时使用同一阶段，后台的同日旧步骤会保留页面最近确认的阶段。
6. 仍不对时用弹窗「**诊断**」按钮：剪贴板会复制解析摘要（含状态来源、进度条步骤、本刊已存记录的键与阶段、稿件号），粘贴给开发者即可一轮定位。

## 回归测试

在扩展目录运行 `node --test tests/tracker.test.cjs`，可检查账户页误追踪、并发写入、编号匹配、阶段统计、批量刷新和备份导入。

## 微信推送（可选，三选一）

在设置页勾选「状态变化时推送到微信」并选择渠道：

| 渠道 | 开通步骤 | 条数限制 |
| --- | --- | --- |
| **Server酱** | [sct.ftqq.com](https://sct.ftqq.com) 扫码登录复制 SendKey；关注「方糖」公众号 | 免费约 5 条/天 |
| **PushPlus** | [pushplus.plus](https://www.pushplus.plus) 扫码登录复制 token；关注「pushplus 推送加」；发送需实名认证 | 免费额度以官网为准 |
| **企业微信应用**（推荐） | 注册企业微信 → 管理后台「我的企业」复制企业 ID →「应用管理」创建自建应用记下 AgentId/Secret →「微信插件」用个人微信扫码关注（消息同时进个人微信） | **无条数限制** |

一轮检查的多个变化会合并为一条推送。

## 许可证

[MIT](LICENSE) © 2026 yulongqing

数据与隐私说明见上文「隐私」一节；本插件不含任何统计、上报或远程代码。
启用微信推送后，状态变化摘要（期刊、编号、状态）会经所选渠道送达你的微信——
这是你主动配置的功能，不启用则无任何数据外发。
