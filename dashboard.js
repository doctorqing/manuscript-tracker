/* dashboard.js — 数据面板：统计、进度轨道、阶段筛选、修正状态、备注、隐藏、历史 */
'use strict';

var listEl = document.getElementById('list');
var emptyEl = document.getElementById('empty');
var toastEl = null;
var stageFilterEl = document.getElementById('stageFilter');
var showHiddenEl = document.getElementById('showHidden');
var noteDrafts = new Map();
var renderPending = false;

var state = {
  manuscripts: {},
  rules: {},
  lastSeenAt: 0,
  stageFilter: '',
  showHidden: false
};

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

function setToast(text, persistent) {
  if (!toastEl || !toastEl.isConnected) {
    toastEl = document.createElement('div');
    toastEl.className = 'toast';
    document.body.appendChild(toastEl);
  }
  toastEl.textContent = text;
  clearTimeout(setToast._t);
  if (!persistent) setToast._t = setTimeout(function () { toastEl.remove(); }, 3000);
}

// 从状态页地址推断投稿系统名称
function systemLabel(rec) {
  var host = '';
  try { host = new URL(rec.statusUrl || '').hostname; } catch (e) { /* 忽略 */ }
  if (/editorialmanager\.com$/i.test(host)) return 'Editorial Manager';
  if (/manuscriptcentral\.com$/i.test(host)) return 'ScholarOne';
  if (/atyponrex\.com$/i.test(host)) return 'Research Exchange';
  if (/springernature\.com$/i.test(host)) return 'Snapp';
  if (/biomedcentral\.com$/i.test(host)) return 'BMC';
  if (/frontiersin\.org$/i.test(host)) return 'Frontiers';
  if (/mdpi\.com$/i.test(host)) return 'MDPI';
  if (/nature\.com$/i.test(host)) return 'Nature MTS';
  return rec.journalSlug || '网页';
}

// 稿件当前阶段：手动修正 > 用户规则 > 自动判定
function stageOf(rec) {
  return MTStages.stageForRecord(rec, state.rules);
}

function daysText(ts) {
  if (!ts) return '';
  var days = Math.floor((Date.now() - ts) / 86400000);
  if (days <= 0) return '今天进入';
  return '已 ' + days + ' 天';
}

/* ---- 进度轨道 ---- */

function trackHTML(rec) {
  var currentKey = stageOf(rec);
  var idx = MTStages.trackIndex(currentKey);
  var steps = MTStages.TRACK.map(function (s, i) {
    var cls = 'step';
    var date = '';
    if (idx >= 0) {
      if (i < idx) cls += ' done';
      else if (i === idx) {
        cls += ' current';
        date = esc(rec.statusDate || '');
      }
    }
    return (
      '<div class="' + cls + '">' +
        '<div class="dot"></div>' +
        '<div class="step-label">' + esc(s.en) + '</div>' +
        '<div class="step-date">' + date + '</div>' +
      '</div>'
    );
  }).join('');
  return '<div class="track">' + steps + '</div>';
}

/* ---- 卡片 ---- */

function overridePanelHTML(rec) {
  var current = stageOf(rec);
  var opts = MTStages.ALL.map(function (s) {
    return '<option value="' + s.key + '"' + (s.key === current ? ' selected' : '') + '>' + esc(s.zh + ' · ' + s.en) + '</option>';
  }).join('');
  if (rec.stageOverride) opts += '<option value="">清除本篇手动修正</option>';
  return (
    '<div class="override-panel hidden" data-panel="override">' +
      '<div class="row">' +
        '<select data-override-stage>' + opts + '</select>' +
        '<input type="text" data-override-status value="' + esc(rec.status) + '" readonly title="网站显示的原始状态文本" />' +
      '</div>' +
      '<label class="chk">' +
        '<input type="checkbox" data-override-rule checked /> ' +
        '以后网站显示该状态文本时都归为所选阶段（保存为规则）' +
      '</label>' +
      '<div class="override-actions">' +
        '<button class="btn tiny primary" data-action="override-save">保存修正</button>' +
        '<button class="btn tiny ghost" data-action="override-cancel">取消</button>' +
      '</div>' +
    '</div>'
  );
}

function historyHTML(rec) {
  var items = (rec.history || []).slice().reverse().map(function (h) {
    var k = MTStages.stageKeyOf(h.status, state.rules);
    return '<li><span class="dim">' + fmtTime(h.at) + '</span>' +
      '<span class="badge kind-' + esc(k) + '" style="font-size:11px;padding:1px 8px;margin-right:8px">' +
      esc(MTStages.info(k).zh) + '</span>' + esc(h.status) + '</li>';
  }).join('');
  return (
    '<div class="history-panel hidden" data-panel="history">' +
      '<ul class="history">' + items + '</ul>' +
    '</div>'
  );
}

function cardHTML(rec) {
  var key = rec.key;
  var note = noteDrafts.has(key) ? noteDrafts.get(key).value : rec.note || '';
  var stage = stageOf(rec);
  var stageInfo = MTStages.info(stage);
  var name = rec.title || rec.id || '(未命名稿件)';
  var idPart = rec.id
    ? esc(rec.id) + ' <span class="sep">·</span> '
    : '';
  var warn = rec.lastError
    ? (rec.lastError.indexOf('动态页面') !== -1
      ? '<span class="dimwarn" title="' + esc(rec.lastError) + '">ℹ 打开期刊页面时自动更新</span>'
      : '<span class="warn" title="' + esc(rec.lastError) + '">⚠ 检查异常</span>')
    : '';

  return (
    '<section class="card' + (rec.hidden ? ' hidden-rec' : '') + '" data-key="' + esc(key) + '">' +
      '<div class="card-head">' +
        '<div class="card-id">' + idPart + esc(systemLabel(rec)) + ' <span class="sep">·</span> ' + esc(rec.journal) + '</div>' +
        '<span class="badge kind-' + esc(stage) + '">' + esc(stageInfo.zh) + ' ' + esc(stageInfo.en) + '</span>' +
      '</div>' +
      '<div class="card-title" title="' + esc(name) + '">' + esc(name) + '</div>' +
      trackHTML(rec) +
      '<div class="card-meta">' +
        '<span>当前阶段 <b>' + esc(stageInfo.zh) + '</b> ' + daysText(MTStages.stageSince(rec, state.rules)) + '</span>' +
        '<span>最近记录 ' + fmtTime(rec.lastCheckedAt) + '</span>' +
        '<span>站点日期 ' + esc(rec.statusDate || '—') + '</span>' +
        (rec.dateSubmitted ? '<span>投稿 ' + esc(rec.dateSubmitted) + '</span>' : '') +
        warn +
      '</div>' +
      overridePanelHTML(rec) +
      '<textarea class="note-area" data-note placeholder="备注：例如已写信催编辑、计划何时再问…（自动保存）">' + esc(note) + '</textarea>' +
      '<div class="card-actions">' +
        '<button class="btn tiny" data-action="open" data-url="' + esc(rec.statusUrl || '') + '">打开投稿页</button>' +
        '<button class="btn tiny" data-action="refresh">检查</button>' +
        '<button class="btn tiny ghost" data-action="toggle-override">修正状态</button>' +
        '<button class="btn tiny ghost" data-action="toggle-history">状态历史 (' + ((rec.history || []).length) + ')</button>' +
        '<button class="btn tiny ghost" data-action="hide">' + (rec.hidden ? '取消隐藏' : '隐藏') + '</button>' +
        '<button class="btn tiny ghost danger" data-action="delete">删除</button>' +
      '</div>' +
      historyHTML(rec) +
    '</section>'
  );
}

/* ---- 渲染 ---- */

function render() {
  var active = document.activeElement;
  if (active && listEl.contains(active) && active.matches('[data-note]')) {
    renderPending = true;
    return;
  }
  renderPending = false;
  var recs = Object.values(state.manuscripts);

  // 统计
  var visible = recs.filter(function (r) { return !r.hidden; });
  document.getElementById('statCount').textContent = visible.length;
  var sources = {};
  visible.forEach(function (r) { sources[r.journalSlug || r.journal || '?'] = true; });
  document.getElementById('statSources').textContent = Object.keys(sources).length;
  var changed = visible.filter(function (r) { return (r.lastChangeAt || 0) > state.lastSeenAt; }).length;
  document.getElementById('statChanges').textContent = changed;

  // 阶段筛选项（只填一次）
  if (stageFilterEl.options.length <= 1) {
    MTStages.ALL.forEach(function (s) {
      var o = document.createElement('option');
      o.value = s.key;
      o.textContent = s.zh + ' · ' + s.en;
      stageFilterEl.appendChild(o);
    });
  }

  // 过滤
  recs = recs.filter(function (r) {
    if (!state.showHidden && r.hidden) return false;
    if (state.stageFilter && stageOf(r) !== state.stageFilter) return false;
    return true;
  });
  recs.sort(function (a, b) { return (b.lastChangeAt || 0) - (a.lastChangeAt || 0); });

  emptyEl.classList.toggle('hidden', recs.length > 0);
  listEl.innerHTML = recs.map(cardHTML).join('');
}

function loadData() {
  return chrome.storage.local.get(['manuscripts', 'stageRules', 'lastSeenAt']).then(function (data) {
    state.manuscripts = MTRecords.readableMap(data.manuscripts);
    state.rules = data.stageRules || {};
    state.lastSeenAt = data.lastSeenAt || 0;
    render();
    // 记录查看时间，“有新变化”从下次打开起重新计数
    return chrome.storage.local.set({ lastSeenAt: Date.now() });
  });
}

/* ---- 事件 ---- */

stageFilterEl.addEventListener('change', function () {
  state.stageFilter = stageFilterEl.value;
  render();
});
showHiddenEl.addEventListener('change', function () {
  state.showHidden = showHiddenEl.checked;
  render();
});

document.getElementById('refreshAll').addEventListener('click', function () {
  setToast('正在检查全部稿件…', true);
  MTUI.request({ type: 'pt:refreshAll' }).then(function (result) {
    setToast(MTUI.refreshSummary(result, false));
  }).catch(function (error) { setToast(error.message); });
});

function withRec(btn, fn) {
  var card = btn.closest('.card');
  var key = card ? card.dataset.key : '';
  if (key && state.manuscripts[key]) fn(state.manuscripts[key], card);
}

listEl.addEventListener('click', function (e) {
  var btn = e.target.closest('[data-action]');
  if (!btn) return;
  var action = btn.dataset.action;

  if (action === 'open') {
    var url = btn.dataset.url || '';
    if (/^https?:/i.test(url)) chrome.tabs.create({ url: url });
    else setToast('没有可打开的状态页');
  } else if (action === 'refresh') {
    setToast('正在检查…', true);
    withRec(btn, function (rec) {
      MTUI.request({ type: 'pt:refreshOne', key: rec.key }).then(function (result) {
        setToast(MTUI.refreshSummary(result, true));
      }).catch(function (error) { setToast(error.message); });
    });
  } else if (action === 'toggle-override') {
    var card1 = btn.closest('.card');
    card1.querySelector('[data-panel="override"]').classList.toggle('hidden');
  } else if (action === 'override-cancel') {
    btn.closest('.override-panel').classList.add('hidden');
  } else if (action === 'toggle-history') {
    var card2 = btn.closest('.card');
    card2.querySelector('[data-panel="history"]').classList.toggle('hidden');
  } else if (action === 'hide') {
    withRec(btn, function (rec) {
      MTUI.request({ type: 'pt:updateRecord', key: rec.key, hidden: !rec.hidden })
        .catch(function (error) { setToast(error.message); });
    });
  } else if (action === 'delete') {
    if (btn.dataset.armed === '1') {
      withRec(btn, function (rec) {
        MTUI.request({ type: 'pt:delete', key: rec.key }).then(function () {
          if (noteDrafts.has(rec.key)) clearTimeout(noteDrafts.get(rec.key).timer);
          noteDrafts.delete(rec.key);
          setToast('已删除');
        }).catch(function (error) { setToast(error.message); });
      });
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

// 修正状态保存
listEl.addEventListener('click', function (e) {
  var btn = e.target.closest('[data-action="override-save"]');
  if (!btn) return;
  var panel = btn.closest('.override-panel');
  var stage = panel.querySelector('[data-override-stage]').value;
  var applyRule = panel.querySelector('[data-override-rule]').checked;
  var status = panel.querySelector('[data-override-status]').value;
  withRec(btn, function (rec) {
    MTUI.request({ type: 'pt:updateRecord', key: rec.key, stage: stage, status: status, applyRule: applyRule })
      .then(function () {
        panel.classList.add('hidden');
        setToast(stage ? '已修正为「' + MTStages.info(stage).zh + '」' : '已清除本篇手动修正');
      }).catch(function (error) { setToast(error.message); });
  });
});

function captureNote(input) {
  var card = input.closest('.card');
  var key = card ? card.dataset.key : '';
  if (!key || !state.manuscripts[key]) return '';
  var previous = noteDrafts.get(key);
  if (previous && previous.value === input.value) return key;
  if (!previous && (state.manuscripts[key].note || '') === input.value) return key;
  if (previous) clearTimeout(previous.timer);
  noteDrafts.set(key, { value: input.value, timer: setTimeout(function () { saveNote(key); }, 400) });
  return key;
}

function saveNote(key) {
  var draft = noteDrafts.get(key);
  if (!draft || draft.saving) return;
  clearTimeout(draft.timer);
  draft.saving = true;
  MTUI.request({ type: 'pt:updateRecord', key: key, note: draft.value }).then(function () {
    if (noteDrafts.get(key) === draft) noteDrafts.delete(key);
  }).catch(function (error) {
    draft.saving = false;
    if (noteDrafts.get(key) === draft) setToast('备注保存失败，' + error.message);
  });
}

listEl.addEventListener('input', function (e) {
  if (e.target.matches('[data-note]')) captureNote(e.target);
});
listEl.addEventListener('change', function (e) {
  if (e.target.matches('[data-note]')) saveNote(captureNote(e.target));
});
listEl.addEventListener('focusout', function (e) {
  if (!e.target.matches('[data-note]')) return;
  saveNote(captureNote(e.target));
  if (renderPending) setTimeout(render, 0);
});
document.addEventListener('visibilitychange', function () {
  if (document.hidden) noteDrafts.forEach(function (_, key) { saveNote(key); });
});

chrome.storage.onChanged.addListener(function (changes, area) {
  if (area !== 'local') return;
  if (changes.manuscripts) {
    state.manuscripts = MTRecords.readableMap(changes.manuscripts.newValue);
    noteDrafts.forEach(function (draft, key) {
      if (state.manuscripts[key]) return;
      clearTimeout(draft.timer);
      noteDrafts.delete(key);
    });
  }
  if (changes.stageRules) state.rules = changes.stageRules.newValue || {};
  if (changes.manuscripts || changes.stageRules) render();
});

loadData().catch(function (error) { setToast(error.message); });
