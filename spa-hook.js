/*
 * spa-hook.js — 在页面主世界（MAIN world）钩住 fetch / XMLHttpRequest
 * Wiley Research Exchange、Springer Nature Snapp、BMC、Frontiers、MDPI Susy 等
 * 投稿系统是单页应用，稿件列表由前端调用 JSON 接口渲染。这里把接口的 JSON 响应
 * 通过 postMessage 转给隔离世界里的 spa-bridge.js 做稿件提取。
 * 注意：只在作者/投稿相关路径下捕获，避免把浏览文章时看到的接口误当成稿件。
 */
(function () {
  'use strict';
  if (window.__MT_HOOKED__) return;
  window.__MT_HOOKED__ = true;

  var MAX_TEXT = 400000;

  function pageAllowsCapture() {
    // 只有在投稿系统自身的页面/作者相关路径下才捕获接口响应，
    // 避免把出版社其他站点（文章页、支持页）的接口误当成稿件。
    var host = location.hostname;
    var path = location.pathname;
    if (/atyponrex\.com$/i.test(host)) return true;
    if (/(^|\.)(snapp|submission)[a-z0-9.-]*\.springernature\.com$/i.test(host)) return true;
    if (/^submission\.biomedcentral\.com$/i.test(host)) return true;
    if (/^susy\.mdpi\.com$/i.test(host)) return true;
    if (/(^|\.)frontiersin\.org$/i.test(host)) {
      return /\/(submission|submissions|dashboard|author)/i.test(path);
    }
    if (/^mts-[a-z0-9-]+\.(nature|springernature)\.com$/i.test(host)) return true;
    return false; // 未知站点不捕获（手动扫描的表格识别不受影响）
  }

  function post(url, method, status, text) {
    try {
      if (!text || text.length > MAX_TEXT) return;
      var t = text.substring(0, MAX_TEXT);
      if (!/^\s*[[{]/.test(t)) return; // 不是 JSON
      window.postMessage({
        __mtHook: true,
        kind: 'json',
        url: String(url || ''),
        method: String(method || 'GET'),
        status: status,
        text: t
      }, window.location.origin);
    } catch (e) { /* 忽略 */ }
  }

  var origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function () {
      var args = arguments;
      var p = origFetch.apply(this, args);
      try {
        var input = args[0];
        var url = typeof input === 'string' ? input : (input && input.url) || '';
        var method = (args[1] && args[1].method) || (input && input.method) || 'GET';
        p.then(function (resp) {
          try {
            var ct = '';
            try { ct = resp.headers.get('content-type') || ''; } catch (e) {}
            if (!resp.ok || (ct && !/json/i.test(ct))) return;
            if (!pageAllowsCapture()) return;
            resp.clone().text().then(function (text) {
              post(resp.url || url, method, resp.status, text);
            }).catch(function () {});
          } catch (e) { /* 忽略 */ }
        }).catch(function () {});
      } catch (e) { /* 忽略 */ }
      return p;
    };
  }

  var XHR = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
  if (XHR) {
    var origOpen = XHR.open;
    XHR.open = function (method, url) {
      this.__mtReq = { method: method, url: url };
      return origOpen.apply(this, arguments);
    };
    var origSend = XHR.send;
    XHR.send = function () {
      var xhr = this;
      try {
        xhr.addEventListener('load', function () {
          try {
            if (!pageAllowsCapture() || xhr.status < 200 || xhr.status >= 300) return;
            var ct = '';
            try { ct = xhr.getResponseHeader('content-type') || ''; } catch (e) {}
            if (ct && !/json/i.test(ct)) return;
            var text = xhr.responseType === 'json' ? JSON.stringify(xhr.response) : xhr.responseText || '';
            var req = xhr.__mtReq || {};
            post(xhr.responseURL || req.url, req.method, xhr.status, text);
          } catch (e) { /* 忽略 */ }
        }, { once: true });
      } catch (e) { /* 忽略 */ }
      return origSend.apply(this, arguments);
    };
  }
})();
