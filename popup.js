/* popup.js — 弹窗：展示全部稿件、手动检查/扫描、导入导出 */
'use strict';

var listEl = document.getElementById('list');
var emptyEl = document.getElementById('empty');
var countEl = document.getElementById('countline');
var toastEl = document.getElementById('toast');
var toastTimer = null;

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function fmtTime(ts) {
  if (!ts) return '—';
  var d = new Date(ts);
  function p(n) { return String(n).padStart(2, '0'); }
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

// 徽标：手动修正 > 用户规则 > 自动判定（阶段模型在 stages.js，与数据面板共用）
var stateRules = {};

function stageOfRec(rec) {
  return MTStages.stageForRecord(rec, stateRules);
}

function setToast(text, keepMs) {
  toastEl.textContent = text;
  toastEl.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  if (keepMs !== 0) {
    toastTimer = setTimeout(function () { toastEl.classList.add('hidden'); }, keepMs || 2500);
  }
}

function historyHTML(rec) {
  var items = (rec.history || []).slice().reverse().map(function (h) {
    return '<li><span class="dim">' + fmtTime(h.at) + '</span>' + esc(h.status) + '</li>';
  }).join('');
  return '<ul class="history hidden">' + items + '</ul>';
}

function cardHTML(rec) {
  var stage = stageOfRec(rec);
  var stageInfo = MTStages.info(stage);
  var name = rec.title || rec.id || '(未命名稿件)';
  var sub = [
    rec.journal ? esc(rec.journal) : '',
    rec.id ? 'ID ' + esc(rec.id) : '',
    rec.dateSubmitted ? '投稿 ' + esc(rec.dateSubmitted) : ''
  ].filter(Boolean).join(' · ');
  var warn = rec.lastError
    ? (rec.lastError.indexOf('动态页面') !== -1
      ? '<span class="warn dimwarn" title="' + esc(rec.lastError) + '">ℹ 打开期刊页面时自动更新</span>'
      : '<span class="warn" title="' + esc(rec.lastError) + '">⚠ 检查异常</span>')
    : '';
  return (
    '<section class="card" data-key="' + esc(rec.key) + '">' +
      '<div class="row1">' +
        '<span class="badge kind-' + esc(stage) + '">' + esc(stageInfo.zh) + '</span>' +
        '<span class="title" title="' + esc(name) + '">' + esc(name) + '</span>' +
      '</div>' +
      (sub ? '<div class="meta">' + sub + '</div>' : '') +
      '<div class="statusline">当前：<b>' + esc(rec.status) + '</b>' +
        (rec.statusDate ? ' <span class="dim">(' + esc(rec.statusDate) + ')</span>' : '') +
      '</div>' +
      '<div class="meta2">上次检查 ' + fmtTime(rec.lastCheckedAt) + warn + '</div>' +
      '<div class="actions">' +
        '<button class="btn tiny" data-action="open" data-url="' + esc(rec.statusUrl || '') + '">打开页面</button>' +
        '<button class="btn tiny" data-action="refresh">检查</button>' +
        '<button class="btn tiny ghost" data-action="history">历史 ' + ((rec.history || []).length) + '</button>' +
        '<button class="btn tiny ghost danger" data-action="delete">删除</button>' +
      '</div>' +
      historyHTML(rec) +
    '</section>'
  );
}

function render() {
  return chrome.storage.local.get(['manuscripts', 'stageRules']).then(function (data) {
    stateRules = data.stageRules || {};
    var map = MTRecords.readableMap(data.manuscripts);
    var recs = Object.values(map).sort(function (a, b) {
      return (b.lastChangeAt || 0) - (a.lastChangeAt || 0);
    });
    countEl.textContent = '共 ' + recs.length + ' 篇稿件 · 本地存储 · 不限数量';
    emptyEl.classList.toggle('hidden', recs.length > 0);
    listEl.innerHTML = recs.map(cardHTML).join('');
  });
}

listEl.addEventListener('click', function (e) {
  var btn = e.target.closest('[data-action]');
  if (!btn) return;
  var card = e.target.closest('.card');
  var key = card ? card.dataset.key : '';
  var action = btn.dataset.action;

  if (action === 'open') {
    var url = btn.dataset.url || '';
    if (/^https?:/i.test(url)) chrome.tabs.create({ url: url });
    else setToast('没有可打开的状态页，请先扫描一次');
  } else if (action === 'refresh') {
    setToast('正在检查该稿件…', 0);
    MTUI.request({ type: 'pt:refreshOne', key: key }).then(function (result) {
      setToast(MTUI.refreshSummary(result, true));
    }).catch(function (e) { setToast('检查失败：' + (e && e.message ? e.message : e)); });
  } else if (action === 'history') {
    var h = card.querySelector('.history');
    if (h) h.classList.toggle('hidden');
  } else if (action === 'delete') {
    if (btn.dataset.armed === '1') {
      MTUI.request({ type: 'pt:delete', key: key }).then(function () {
        setToast('已删除');
      }).catch(function (e) { setToast('删除失败：' + (e && e.message ? e.message : e)); });
    } else {
      btn.dataset.armed = '1';
      btn.textContent = '确认删除?';
      btn.classList.add('danger-armed');
      setTimeout(function () {
        if (btn.isConnected) {
          btn.dataset.armed = '';
          btn.textContent = '删除';
          btn.classList.remove('danger-armed');
        }
      }, 3000);
    }
  }
});

document.getElementById('refreshAll').addEventListener('click', function () {
  setToast('正在检查全部稿件…', 0);
  MTUI.request({ type: 'pt:refreshAll' }).then(function (result) {
    setToast(MTUI.refreshSummary(result, false));
  }).catch(function (e) { setToast('检查失败：' + (e && e.message ? e.message : e)); });
});

// 单页应用投稿系统的域名才注入接口钩子（其余站点手动扫描只做表格识别）
function hostOkForHook(url) {
  try {
    var h = new URL(url).hostname;
    return (
      /atyponrex\.com$/i.test(h) ||
      /(^|\.)(snapp|submission)[a-z0-9.-]*\.springernature\.com$/i.test(h) ||
      /^submission\.biomedcentral\.com$/i.test(h) ||
      /^susy\.mdpi\.com$/i.test(h) ||
      /(^|\.)frontiersin\.org$/i.test(h)
    );
  } catch (e) { return false; }
}

document.getElementById('scanTab').addEventListener('click', async function () {
  var tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  var tab = tabs && tabs[0];
  if (!tab || !/^https?:/i.test(tab.url || '')) {
    setToast('当前标签页不是网页');
    return;
  }
  setToast('正在扫描页面所有 frame…', 0);
  var errors = [];
  try {
    var addHook = hostOkForHook(tab.url);
    var files = ['stages.js', 'parse.js', 'report.js'];
    if (addHook) files.push('spa-bridge.js');
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      files: files
    });
    // 单页应用（Snapp / Wiley REX 等）：补装接口钩子
    if (addHook) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id, allFrames: true },
          files: ['spa-hook.js'],
          world: 'MAIN'
        });
      } catch (e) {
        errors.push('接口钩子: ' + (e && e.message ? e.message : e));
      }
    }
  } catch (e) {
    setToast('扫描失败：' + (e && e.message ? e.message : e));
    return;
  }
  // 每个 frame 实际执行扫描并带回结果（识别条数 / 错误原因）
  var res;
  try {
    res = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: async function () {
        try {
          if (!(self.PTReport && self.PTReport.scanAndReport)) return { error: '脚本未就绪' };
          return { count: await self.PTReport.scanAndReport(true) };
        } catch (err) {
          return { error: String((err && err.message) || err) };
        }
      }
    });
  } catch (e) {
    setToast('扫描失败：' + (e && e.message ? e.message : e));
    return;
  }
  var total = 0;
  (res || []).forEach(function (r) {
    if (r && r.result) {
      if (typeof r.result.count === 'number') total += r.result.count;
      if (r.result.error) errors.push(r.result.error);
    }
  });

  if (total > 0) {
    setToast('扫描完成，已处理 ' + total + ' 条稿件记录' + (errors.length ? '，部分页面出现错误' : ''));
    return;
  }

  // 0 条：采集原因并自动复制诊断
  var reason = '页面没有可识别的稿件状态';
  try {
    var dg = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: function () {
        try { return (self.PTReport && self.PTReport.diagnose) ? self.PTReport.diagnose() : null; }
        catch (e) { return { error: String((e && e.message) || e) }; }
      }
    });
    var info = dg && dg[0] && dg[0].result;
    if (info) {
      if (info.error) reason = '诊断失败：' + info.error;
      else if (info.authPage) reason = '这是账户页面，请登录后打开稿件列表再扫描';
      else if (info.translated && info.statusSource !== 'snapp-progress') reason = '译文中未找到可识别的状态，可切回原文后再扫描';
      else if (info.menuPage) reason = '作者菜单/目录页（此类页面不追踪）';
      else if (info.formOrConsent) reason = 'Cookie 同意框或投稿向导页（此类页面不追踪）';
      else if (info.statusSource && info.statusSource !== 'none') reason = '状态已找到（' + info.statusSource + '）但缺少稿件编号或标题';
      else if (info.progressSteps && info.progressSteps.length) reason = '无状态句，进度条无法确定当前步骤';
      if (!info.authPage) {
        if (info.storedTotal !== undefined) reason += ' | 已存记录 ' + info.storedTotal + ' 条';
        try {
          await navigator.clipboard.writeText(JSON.stringify(info, null, 2));
          reason += '；诊断已复制';
        } catch (e) { /* 剪贴板不可用 */ }
      }
    }
  } catch (e) { /* 忽略 */ }
  if (errors.length) reason += ' | ' + errors.join('; ');
  render();
  setToast('未识别到稿件：' + reason);
});

document.getElementById('diagBtn').addEventListener('click', async function () {
  var tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  var tab = tabs && tabs[0];
  if (!tab || !/^https?:/i.test(tab.url || '')) {
    setToast('当前标签页不是网页');
    return;
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['stages.js', 'parse.js', 'report.js']
    });
    var res = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: function () {
        return (self.PTReport && self.PTReport.diagnose) ? self.PTReport.diagnose() : null;
      }
    });
    var info = res && res[0] && res[0].result;
    if (!info) {
      setToast('诊断失败：页面脚本未就绪');
      return;
    }
    await navigator.clipboard.writeText(JSON.stringify(info, null, 2));
    setToast('诊断信息已复制到剪贴板（已脱敏），请粘贴给开发者');
  } catch (e) {
    setToast('诊断失败：' + (e && e.message ? e.message : e));
  }
});

document.getElementById('exportBtn').addEventListener('click', function () {
  MTUI.request({ type: 'pt:export' }).then(function (result) {
    var blob = new Blob([JSON.stringify(result.backup, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'manuscripts-backup-' + result.backup.exportedAt.slice(0, 10) + '.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
  }).catch(function (error) { setToast('导出失败，' + error.message); });
});

document.getElementById('importBtn').addEventListener('click', function () {
  document.getElementById('importFile').click();
});

document.getElementById('importFile').addEventListener('change', async function (e) {
  var file = e.target.files && e.target.files[0];
  if (!file) return;
  e.target.value = '';
  try {
    var backup = JSON.parse(await file.text());
    var result = await MTUI.request({ type: 'pt:import', backup: backup });
    setToast('导入完成，新增 ' + result.added + ' 篇，更新 ' + result.updated + ' 篇' +
      (result.ignored ? '，已归档 ' + result.ignored + ' 条旧版误识别记录' : ''));
  } catch (error) {
    setToast('导入失败，' + error.message);
  }
});

document.getElementById('openDashboard').addEventListener('click', function () {
  chrome.tabs.create({ url: 'dashboard.html' });
});

document.getElementById('openOptions').addEventListener('click', function () {
  chrome.runtime.openOptionsPage();
});

chrome.storage.onChanged.addListener(function (changes, area) {
  if (area === 'local' && (changes.manuscripts || changes.stageRules)) render();
});

render();
