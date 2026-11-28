/*
 * detector.js — 自动扫描调度
 * 传统页面：加载完成后扫描一次。
 * 单页应用（Wiley REX / Snapp / BMC / Frontiers 等）：表格由前端动态渲染、
 * 页面切换不刷新文档，因此额外用 MutationObserver 监听 DOM 变化、
 * 并轮询 URL 变化，触发重新扫描（有次数上限，避免无谓开销）。
 */
(function () {
  'use strict';
  if (self.__MT_DETECTOR__) return;
  self.__MT_DETECTOR__ = true;
  var scanCount = 0;
  var observerStarted = false;
  var lastHref = location.href;
  var MAX_DOM_SCANS = 60;

  function run() {
    scanCount++;
    void self.PTReport.scanAndReport(false).catch(function () { /* 页面或扩展正在重载 */ });
  }

  function startObservers() {
    if (observerStarted) return;
    observerStarted = true;

    function startMo() {
      if (!document.body) { setTimeout(startMo, 300); return; }
      var pending = false;
      try {
        var observer = new MutationObserver(function () {
          if (pending || scanCount >= MAX_DOM_SCANS) return;
          pending = true;
          setTimeout(function () {
            pending = false;
            run();
          }, 1200);
        });
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang', 'class'] });
      } catch (e) { /* 忽略 */ }
    }
    startMo();

    // 单页应用路由切换（pushState/replaceState 不触发页面事件）
    setInterval(function () {
      if (location.href !== lastHref) {
        lastHref = location.href;
        scanCount = 0;
        setTimeout(run, 1000);
      }
    }, 2000);

    // 回到标签页/窗口获得焦点时补扫一次：SPA 可能在后台才拉到数据，
    // 或用户离开期间站点状态已更新
    var lastEventScan = 0;
    function onWake() {
      var now = Date.now();
      if (now - lastEventScan < 5000) return;
      lastEventScan = now;
      setTimeout(run, 400);
    }
    try {
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden) onWake();
      });
      window.addEventListener('focus', onWake);
    } catch (e) { /* 忽略 */ }
  }

  function initialScan() {
    // 单页应用（Snapp / Wiley REX 等）首次渲染可能较慢，按固定节奏多扫几次，
    // MutationObserver 与 URL 轮询继续负责后续变化
    setTimeout(run, 600);
    setTimeout(run, 2500);
    setTimeout(run, 5000);
    startObservers();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialScan);
  } else {
    initialScan();
  }
})();
