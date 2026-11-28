/*
 * spa-bridge.js — 隔离世界里的桥接脚本
 * 接收 MAIN 世界 spa-hook.js 发来的 JSON 接口响应，提取稿件后上报后台。
 */
(function () {
  'use strict';
  // 弹窗手动扫描可能重复注入，避免注册两个监听器导致消息翻倍
  if (self.__MT_BRIDGE__) return;
  self.__MT_BRIDGE__ = true;

  window.addEventListener('message', function (ev) {
    try {
      if (ev.source !== window) return;
      var d = ev.data;
      if (!d || d.__mtHook !== true || d.kind !== 'json' || d.status < 200 || d.status >= 300) return;
      if (!self.PTParse || !self.PTParse.parseManuscriptsFromJSON) return;

      var root;
      try { root = JSON.parse(d.text); } catch (e) { return; }
      var items = self.PTParse.parseManuscriptsFromJSON(root);
      if (!items.length) return;

      var info = self.PTReport.detectJournal();
      // 共享平台（如 submission.springernature.com）的页面标题往往不含期刊名，
      // 优先用接口数据里的期刊字段
      var jName = self.PTParse.findJournalNameInJSON
        ? self.PTParse.findJournalNameInJSON(root) : '';
      if (jName) info = { slug: info.slug, label: jName };
      var apiUrl = '';
      if (d.url && String(d.method).toUpperCase() === 'GET') {
        try { apiUrl = new URL(d.url, location.href).href; } catch (e) { /* 当前 JSON 仍可用于更新 */ }
      }

      var p = chrome.runtime.sendMessage({
        type: 'pt:track',
        url: location.href,
        apiUrl: apiUrl,
        journalSlug: info.slug,
        journalLabel: info.label,
        manuscripts: items
      });
      if (p && p.catch) p.catch(function () { /* 扩展重载后上下文失效 */ });
    } catch (e) { /* 忽略 */ }
  });
})();
