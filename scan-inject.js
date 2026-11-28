/* scan-inject.js — 由弹窗通过 chrome.scripting 注入后立即执行一次扫描
 * force=true：用户手动触发，跳过站点/路径限制，任何页面都可以尝试识别 */
void self.PTReport.scanAndReport(true).catch(function () { /* 页面或扩展正在重载 */ });
