/*
 * report.js — 扫描当前 frame 并把结果上报给后台
 * 内容脚本加载后自动可用；弹窗的“扫描当前页面”也会把本文件注入到所有 frame。
 * autoScanAllowed 定义了哪些站点/路径允许自动识别；
 * 弹窗手动扫描会以 force=true 跳过限制，任何页面都可尝试。
 */
(function (global) {
  'use strict';
  var lastScan;

  function norm(s) {
    return (s || '').replace(/\s+/g, ' ').trim();
  }

  /* ---------- 站点规则 ---------- */

  // 专门用于投稿/作者中心的站点：整站允许自动识别
  function isDedicatedSubmissionHost(host) {
    return (
      /editorialmanager\.com$/i.test(host) ||
      /manuscriptcentral\.com$/i.test(host) ||
      /atyponrex\.com$/i.test(host) ||                             // Wiley Research Exchange、IEEE Author Portal 等
      /(^|\.)(snapp|submission)[a-z0-9.-]*\.springernature\.com$/i.test(host) || // Springer Nature Snapp（snapp. / submission. 等子域）
      /^submission\.biomedcentral\.com$/i.test(host) ||            // BMC 投稿系统
      /^susy\.mdpi\.com$/i.test(host)                              // MDPI Susy
    );
  }

  // 大站（frontiersin.org / nature.com）只在投稿相关区域启用自动识别
  function isGatedHostWithAuthorPath(host, pathname) {
    if (/(^|\.)frontiersin\.org$/i.test(host)) {
      return /\/(submission|submissions|dashboard|author)/i.test(pathname);
    }
    if (/(^|\.)nature\.com$/i.test(host)) {
      // Nature 系期刊的 eJournalPress 投稿站：mts-xxx.nature.com / *.plex
      return /^mts-/i.test(host) || /\.plex$/i.test(pathname) || /\/cgi-bin\//i.test(pathname);
    }
    return false;
  }

  function autoScanAllowed(loc) {
    var host = loc.hostname;
    var path = loc.pathname;
    return isDedicatedSubmissionHost(host) || isGatedHostWithAuthorPath(host, path);
  }

  // MAIN 世界里的 API 钩子只在投稿系统相关站点安装
  function hookInstallAllowed(loc) {
    var host = loc.hostname;
    return (
      /atyponrex\.com$/i.test(host) ||
      /(^|\.)(snapp|submission)[a-z0-9.-]*\.springernature\.com$/i.test(host) ||
      /^submission\.biomedcentral\.com$/i.test(host) ||
      /^susy\.mdpi\.com$/i.test(host) ||
      /(^|\.)frontiersin\.org$/i.test(host)
    );
  }

  /* ---------- 期刊识别 ---------- */

  // 路径里常见的“非期刊”段
  var GENERIC_SEGMENTS = {
    journal: 1, journals: 1, author: 1, authors: 1, submit: 1, submission: 1,
    submissions: 1, app: 1, dashboard: 1, home: 1, index: 1, authorcenter: 1
  };

  function chooseSlug(segments) {
    for (var i = 0; i < segments.length; i++) {
      var s = (segments[i] || '').replace(/\.[a-z0-9]+$/i, '');
      if (s && !GENERIC_SEGMENTS[s.toLowerCase()]) return s;
    }
    return '';
  }

  function detectJournal() {
    var topTitle = '';
    try {
      topTitle = window.top && window.top.document ? window.top.document.title : '';
    } catch (e) { /* 跨域 frame 读不到顶层标题 */ }
    var docTitle = norm(topTitle || document.title || '');

    var segments = location.pathname.split('/').filter(Boolean);
    var slug = norm((segments[0] || '').replace(/\.[a-z0-9]+$/i, ''));
    var host = location.hostname;

    var slugPart = host;
    if (/editorialmanager\.com$/i.test(host)) slugPart = slug || host;
    else if (/manuscriptcentral\.com$/i.test(host)) slugPart = slug || host.split('.')[0];
    else if (/atyponrex\.com$/i.test(host)) slugPart = chooseSlug(segments) || host.split('.')[0];
    // 以下这些是“多期刊共享”的投稿平台，路径里没有稳定期刊段；
    // slug 必须恒定，否则同一稿件在列表页/详情页会生成不同键导致重复条目
    else if (/(^|\.)(snapp|submission)[a-z0-9.-]*\.springernature\.com$/i.test(host)) slugPart = 'springernature';
    else if (/^submission\.biomedcentral\.com$/i.test(host)) slugPart = 'biomedcentral';
    else if (/^susy\.mdpi\.com$/i.test(host)) slugPart = 'mdpi';
    else if (/(^|\.)frontiersin\.org$/i.test(host)) slugPart = 'frontiers';
    else if (/^mts-[a-z0-9]+\.(nature|springernature)\.com$/i.test(host)) slugPart = host.split('.')[0].replace(/^mts-/i, '');

    // 从页面标题里猜期刊全名（如 “Editorial Manager(R) for Journal X”）
    var NOISE_LABEL_RE = /^(author|reviewer|editor)(\s+(main\s+)?(menu|center|dashboard|home))?$/i;
    var NOISE_PARTS_RE = /editorial\s*manager|scholarone|manuscript\s*central|manuscripts|author(\s+(main\s+)?(menu|center|dashboard))?|reviewer(\s+(main\s+)?menu)?|research\s*exchange|dashboard|portal|^em$|snapp|frontiers|main\s+menu|notifications?/i;
    var label = '';
    var m = docTitle.match(/for\s+(.+?)(\s*[-–—|:]|$)/i);
    if (m) label = m[1].trim();
    if (!label) {
      var parts = docTitle.split(/\s*[-–—|:]\s*/).filter(function (p) {
        return p && !NOISE_PARTS_RE.test(p);
      });
      if (parts.length) label = parts[0].trim();
    }
    // 像功能页标题（“Welcome to ... submission system”、“Author Main Menu”）的不如用 slug
    if (!label || label.length > 60 || NOISE_LABEL_RE.test(label) ||
        /submission|tracking|welcome|login|register|files\s+attached/i.test(label)) label = '';
    return { slug: slugPart, label: label || slugPart };
  }

  /* ---------- 扫描与上报 ---------- */

  // Cookie 同意框等小 iframe（常小于 60px）：跳过，避免把同意按钮拼成稿件
  function isJunkFrame() {
    try {
      if (window.self !== window.top) {
        if (window.innerWidth < 60 || window.innerHeight < 60) return true;
        var w = null;
        try { w = window.frameElement; } catch (e) { w = null; }
        if (w) {
          var r = w.getBoundingClientRect();
          if (r.height < 60 || r.width < 60) return true;
        }
      }
    } catch (e) { /* 跨域 frame 拿不到尺寸，忽略 */ }
    return false;
  }

  // force=true 时跳过站点限制（用于弹窗手动“扫描当前页面”）
  async function scanAndReport(force) {
    if (!global.PTParse) return 0;
    if (isJunkFrame()) return 0;
    if (!force && !autoScanAllowed(location)) return 0;
    var url = location.href;
    var found;
    try {
      found = global.PTParse.parseManuscriptsFromDocument(document, { url: url });
    } catch (e) {
      // 解析异常不再静默：打印到控制台，便于 F12 排查
      try { console.warn('[ManuscriptTracker] 解析异常:', e); } catch (e2) {}
      if (force) throw e;
      return 0;
    }
    if (!found.length) {
      lastScan = undefined;
      return 0;
    }
    var scan = { url: url, snapshot: JSON.stringify(found) };
    if (!force && lastScan && lastScan.url === url && lastScan.snapshot === scan.snapshot) return 0;
    lastScan = scan;
    var info = detectJournal();
    // 卡片解析可能从页面里读出更准确的期刊名（如 Snapp 详情页顶部的期刊标题）
    for (var i = 0; i < found.length; i++) {
      if (found[i].journalFromPage) {
        info = { slug: info.slug, label: found[i].journalFromPage };
        break;
      }
    }
    try {
      var result = await chrome.runtime.sendMessage({
        type: 'pt:track',
        url: url,
        force: force === true, // 手动扫描绕过删除墓碑
        journalSlug: info.slug,
        journalLabel: info.label,
        manuscripts: found
      });
      if (!result || !result.ok) throw new Error(result && result.error || '扩展后台没有响应');
      return result.tracked;
    } catch (error) {
      if (lastScan === scan) lastScan = undefined;
      throw error;
    }
  }

  // 诊断当前页面：返回脱敏的解析摘要 + 本刊已存记录的键与阶段，
  // 用于远程排查“页面已变但插件没更新”一类问题（异步，executeScript 会等待）。
  function diagnose() {
    if (!global.PTParse || !global.PTParse.diagnoseCards) return Promise.resolve(null);
    var base;
    try {
      base = global.PTParse.diagnoseCards(document, { url: location.href });
    } catch (e) {
      return Promise.resolve({ error: String((e && e.message) || e) });
    }
    if (base.authPage) return Promise.resolve(base);
    var info = detectJournal();
    base.slug = info.slug;
    base.journal = info.label;
    return chrome.storage.local.get(['manuscripts', 'dismissed', 'stageRules']).then(function (data) {
      var ms = data.manuscripts || {};
      var ds = data.dismissed || {};
      var rules = data.stageRules || {};
      base.stored = Object.keys(ms)
        .filter(function (k) {
          var r = ms[k];
          return r && typeof r === 'object' && r.journalSlug === info.slug;
        })
        .map(function (k) {
          var r = ms[k] || {};
          return {
            key: k,
            id: r.id || '',
            stage: self.MTStages ? MTStages.stageForRecord(r, rules) : '',
            status: r.status,
            hidden: !!r.hidden,
            lastChangeAt: r.lastChangeAt ? new Date(r.lastChangeAt).toISOString().slice(0, 16) : ''
          };
        });
      base.storedTotal = Object.keys(ms).length;
      base.dismissedKeys = Object.keys(ds).filter(function (k) {
        return k.indexOf(info.slug + '::') === 0;
      });
      return base;
    }).catch(function (e) {
      base.storageError = String((e && e.message) || e);
      return base;
    });
  }

  global.PTReport = {
    detectJournal: detectJournal,
    scanAndReport: scanAndReport,
    diagnose: diagnose,
    autoScanAllowed: autoScanAllowed,
    hookInstallAllowed: hookInstallAllowed,
    isGatedHostWithAuthorPath: isGatedHostWithAuthorPath
  };
})(typeof self !== 'undefined' ? self : this);
