/*
 * parse.js — 通用“稿件状态”解析器
 * 同时用于内容脚本与后台 Service Worker（通过全局对象 PTParse 暴露）。
 * 两种策略：
 * 1) 表格识别：寻找表头含 Status / Title / Manuscript / Date 关键词的 <table>，
 *    适用于 Editorial Manager、ScholarOne、Nature MTS(main.plex) 等服务端渲染页面；
 * 2) JSON 识别：在投稿系统前端（Wiley Research Exchange、Snapp、BMC、Frontiers、
 *    MDPI Susy 等单页应用）的接口响应里，递归查找“状态字段 + 标题/编号字段”并存的对象。
 */
(function (global) {
  'use strict';

  function norm(s) {
    return (s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  }

  /* ---------------- 表格策略 ---------------- */

  function isVisible(el) {
    try {
      var win = el.ownerDocument && el.ownerDocument.defaultView;
      if (!win || !win.getComputedStyle) return true; // DOMParser 解析出的文档未渲染，视为可见
      var st = win.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden';
    } catch (e) {
      return true;
    }
  }

  // 把表头文字映射为字段类型
  function classifyHeader(h) {
    var t = (h || '').toLowerCase();
    if (!t) return null;
    if (/title/.test(t)) return 'title';
    if (/status/.test(t)) return /date/.test(t) ? 'statusDate' : 'status';
    if (/decision|stage|recommendation/.test(t)) return 'status';
    if (/date/.test(t)) {
      if (/submit/.test(t)) return 'dateSubmitted';
      if (/status|decision|updated|change/.test(t)) return 'statusDate';
      return 'otherDate';
    }
    if (/manuscript|tracking|article|submission|^id$|no\.?$|#|paper id/.test(t)) return 'id';
    return null;
  }

  // 表格单元：兼容真实 <th>/<td> 与 ARIA 网格（role=cell/gridcell/columnheader）——
  // ScholarOne 新版 Author Dashboard 用 div 网格而不是 <table>
  function rowCells(row) {
    var children = Array.prototype.slice.call(row.children || []).filter(function (child) {
      var role = (child.getAttribute && child.getAttribute('role')) || '';
      return /^(TH|TD)$/.test(child.tagName) || /^(cell|gridcell|columnheader|rowheader)$/.test(role);
    });
    if (children.length) return children;
    return Array.prototype.slice.call(
      row.querySelectorAll("th, td, [role='cell'], [role='gridcell'], [role='columnheader'], [role='rowheader']")
    ).filter(function (cell) {
      if (!cell.closest) return true; // 测试桩等无 closest 的对象直接放行
      var holder = cell.closest("tr, [role='row']");
      return holder === row;
    });
  }

  // 表格行：真实 <table> 用 <tr>，ARIA 网格用 [role='row']（剔除嵌套表的行）
  function gridRows(container) {
    var selector = container.tagName === 'TABLE' ? 'tr' : "[role='row']";
    var rows = Array.prototype.slice.call(container.querySelectorAll(selector));
    return rows.filter(function (row) {
      if (!row.closest) return true; // 测试桩等无 closest 的对象直接放行
      var holder = row.closest("table, [role='table'], [role='grid']");
      return holder === container;
    });
  }

  function parseTable(table) {
    var rows = gridRows(table);
    if (rows.length < 2) return [];

    // 在前几行中定位表头行
    var headerIdx = -1;
    var colTypes = null;
    for (var i = 0; i < Math.min(rows.length, 6); i++) {
      var cells = rowCells(rows[i]);
      if (cells.length < 2) continue;
      var types = cells.map(function (c) { return classifyHeader(norm(c.textContent)); });
      var has = function (t) { return types.indexOf(t) !== -1; };
      var score =
        (has('status') ? 3 : 0) +
        (has('title') ? 2 : 0) +
        (has('id') ? 2 : 0) +
        (has('dateSubmitted') || has('statusDate') ? 1 : 0);
      var ok = has('status') && (has('title') || (has('id') && (has('dateSubmitted') || has('statusDate'))));
      if (ok && score >= 4) {
        headerIdx = i;
        colTypes = types;
        break;
      }
    }
    if (headerIdx === -1) return [];

    var out = [];
    for (var r = headerIdx + 1; r < rows.length; r++) {
      var row = rows[r];
      if (!isVisible(row)) continue;
      var rc = rowCells(row);
      if (rc.length < 2) continue; // 分组标题行（单个合并单元格）等
      var rec = { id: '', title: '', status: '', dateSubmitted: '', statusDate: '' };
      for (var c = 0; c < Math.min(rc.length, colTypes.length); c++) {
        var type = colTypes[c];
        if (!type || type === 'otherDate') continue;
        var val = norm(rc[c].textContent);
        if (!val || rec[type]) continue;
        rec[type] = val;
      }
      if (rec.status && (rec.id || rec.title) && !hasPageUiFields(rec)) out.push(rec);
    }
    return out;
  }

  /* ---------- 阶段判定 ----------
   * 阶段规则表、里程碑后继表统一放在 stages.js（MTStages），
   * 由内容脚本/后台在加载 parse.js 之前引入，供解析、弹窗、数据面板共用。
   */

  /* ---------- 进度条（Progress so far） ---------- */

  var STEP_VOCAB_RE = [
    /submission\s+received/i, /technical\s+check/i, /quality\s+check/i, /initial\s+validation/i,
    /editorial\s+assignment/i, /editor\s+assigned/i, /with\s+(the\s+)?editor/i, /awaiting\s+editor/i,
    /under\s+review/i, /in\s+review/i, /peer\s+review/i, /independent\s+review/i, /interactive\s+review/i,
    /reviews?\s+(received|completed|finali[sz]ed)/i, /required\s+reviews/i,
    /decision/i, /revise/i, /revision/i,
    /accept/i, /reject/i, /declin/i, /withdraw/i, /in\s+production/i, /publish/i,
    /final\s+(validation|decision)/i
  ];

  function isStepItemText(t) {
    if (!t || t.length > 48) return false;
    if (isDateOnly(t)) return false;
    if (/[a-z][A-Z]/.test(t)) return false; // DOM 拼接痕迹
    for (var i = 0; i < STEP_VOCAB_RE.length; i++) {
      if (STEP_VOCAB_RE[i].test(t)) return true;
    }
    return false;
  }

  function elClassText(el) {
    try {
      return String(el.className || '') + ' ' + (el.parentElement ? String(el.parentElement.className) : '');
    } catch (e) {
      return '';
    }
  }

  function isDoneItem(el, text) {
    if (/^[✓✔☑]/.test(text)) return true;
    return /done|complete[ds]?\b|finished|passed|checkmark|visited/i.test(elClassText(el));
  }

  function isCurrentClass(el) {
    return /(^|\s)(current|active|in-progress|inprogress|pending)(\s|$)/i.test(elClassText(el));
  }

  // 当前步骤常用“加粗”标示（如 Snapp/Frontiers 的进度条）；检查元素及其邻近节点
  function isBoldItem(el) {
    try {
      var view = el.ownerDocument && el.ownerDocument.defaultView;
      if (!view || !view.getComputedStyle) return false;
      var nodes = [el, el.parentElement];
      if (el.children) {
        for (var ci = 0; ci < el.children.length && ci < 4; ci++) nodes.push(el.children[ci]);
      }
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (!n) continue;
        if (/^(B|STRONG)$/.test(n.tagName)) return true;
        var fw = String(view.getComputedStyle(n).fontWeight || '');
        if (/^(700|[6-9]\d\d|bold|bolder)$/i.test(fw)) return true;
      }
    } catch (e) { /* 忽略 */ }
    return false;
  }

  // “Progress so far”类标题检测：有这类标题的进度条只渲染已到达的步骤
  // （Snapp 实测：打勾的是已完成，最后一个空心圆点是当前阶段，未来步骤不显示），
  // 此时“最后一项 = 当前阶段”。
  function hasProgressHeading(parent) {
    var node = parent;
    for (var up = 0; node && up < 4; up++, node = node.parentElement) {
      var kids = node.children || [];
      for (var i = 0; i < kids.length && i < 30; i++) {
        var t = norm(kids[i].textContent);
        if (t && t.length <= 60 && /progress\s+so\s+far|submission\s+progress|status\s+progress|progress\s+tracker/i.test(t)) {
          return true;
        }
      }
    }
    return false;
  }

  // 提取进度条的有序步骤列表与其容器信息。
  // reachedOnly=true 表示该进度条只包含已到达的步骤，最后一项即当前阶段。
  // 页面类名多为哈希值，因此不依赖特定 class，按“自身文本像步骤名”广泛收集。
  function collectProgressInfo(doc) {
    var items = [];
    var seenEls = [];
    function consider(el) {
      if (items.length > 400) return;
      for (var s = 0; s < seenEls.length; s++) {
        if (seenEls[s] === el) return;
      }
      seenEls.push(el);
      var t = norm(el.textContent);
      if (!isStepItemText(t)) return;
      items.push({ el: el, text: t });
    }
    var sel1 = doc.querySelectorAll("li,[class*='step' i],[class*='stage' i],[class*='progress' i]");
    for (var i1 = 0; i1 < sel1.length && i1 < 400; i1++) consider(sel1[i1]);
    var sel2 = doc.querySelectorAll('div,span,p,td,dd,dt,h2,h3,h4,a,strong,b,em,label');
    for (var i2 = 0; i2 < sel2.length && i2 < 4000; i2++) consider(sel2[i2]);
    // 只保留最内层（外层容器会把多个步骤的文本串在一起）
    var leaf = items.filter(function (it) {
      for (var j = 0; j < items.length; j++) {
        if (items[j] !== it && it.el.contains(items[j].el)) return false;
      }
      return true;
    });
    if (leaf.length < 2) return { items: [], parent: null, reachedOnly: false };
    // 两个选择器合并后可能打乱文档顺序，按 DOM 位置恢复（“下一步”依赖顺序）
    leaf.sort(function (a, b) {
      return (a.el.compareDocumentPosition(b.el) & 4) ? -1 : 1;
    });

    // 按共同祖先分组（每步可能套自己的 div），逐层上溯直到找到 >=2 步的组；
    // leaf 已按文档位置排序，组内顺序即工作流顺序
    for (var depth = 0; depth <= 3; depth++) {
      var groups = [];
      leaf.forEach(function (it) {
        var p = it.el;
        for (var d = 0; d <= depth && p; d++) p = p.parentElement;
        var g = null;
        for (var i = 0; i < groups.length; i++) {
          if (groups[i].parent === p) { g = groups[i]; break; }
        }
        if (!g) { g = { parent: p, items: [] }; groups.push(g); }
        g.items.push(it);
      });
      var best = null;
      for (var k = 0; k < groups.length; k++) {
        if (groups[k].items.length >= 2 && (!best || groups[k].items.length > best.items.length)) {
          best = groups[k];
        }
      }
      if (best) {
        return { items: best.items, parent: best.parent, reachedOnly: hasProgressHeading(best.parent) };
      }
    }
    return { items: [], parent: null, reachedOnly: false };
  }

  // 无状态句时，用各种标记猜当前步骤；猜不出就返回空（宁可少说不可说错）
  function guessCurrentFromSteps(steps) {
    var i, a;
    for (i = 0; i < steps.length; i++) {
      try { a = steps[i].el.getAttribute('aria-current') || ''; } catch (e) { a = ''; }
      if (a && a !== 'false') return steps[i].text;
    }
    for (i = 0; i < steps.length; i++) {
      if (isCurrentClass(steps[i].el)) return steps[i].text;
    }
    // 恰有一个加粗步骤 → 当前（进度条常用加粗标示当前阶段）
    var bold = [];
    for (i = 0; i < steps.length; i++) {
      if (isBoldItem(steps[i].el)) bold.push(steps[i].text);
    }
    if (bold.length === 1) return bold[0];
    var anyDone = false;
    var firstNotDone = null;
    for (i = 0; i < steps.length; i++) {
      if (isDoneItem(steps[i].el, steps[i].text)) { anyDone = true; continue; }
      if (!firstNotDone) firstNotDone = steps[i].text;
    }
    if (anyDone && firstNotDone) return firstNotDone;
    return '';
  }

  /* ---------------- 卡片/正文布局策略（Snapp 详情页等单页应用） ----------------
   * 很多现代投稿系统没有表格、数据也可能抓不到接口，但页面渲染完成后
   * 正文里一定同时出现三样东西：状态句、论文标题、稿件号。逐一启发式提取，
   * 三者齐全才认定为一篇稿件，避免误报。
   */

  var STATUS_SENTENCE_RE = /receiv\w*\s+(your|the)\s+submission|technical\s+checks?|quality\s+checks?|initial\s+validation|editorial\s+assignment|with\s+(the\s+)?editor|editor\s+(assigned|invited|handling)|under\s+review|in\s+review|peer\s+review|reviewers?\s+(assigned|invited|accepted|completed)|required\s+reviews?\s+completed|decision\s+in\s+process|decision\s+(sent|made|pending)|revis\w+|accept\w*|reject\w*|declin\w*|withdraw\w*|in\s+production|\bproofs?\b|publish\w*|awaiting|pending|submission\s+received|now\s+in\s+(the\s+)?[a-z\s]{3,60}(stage|phase)|submitted/i;

  // “Technical check - done”这类进度步骤标签不是当前状态
  var STEP_LABEL_RE = /\s[-–—]\s*(done|completed?|pending|in\s+progress|not\s+started)\s*$/i;

  // 进度侧栏里的裸步骤名（如 “Submission received”“Technical check”“Peer review”）。
  // 它们虽然像状态，但只是流程节点；当页面同时存在完整状态句时应优先句子。
  var BARE_STEP_RE = /^(submission\s+received|technical\s+checks?|quality\s+checks?|initial\s+validation|editorial\s+assignment|independent\s+review|interactive\s+review|review\s+finali[sz]ed|final\s+validation|final\s+decision|needs\s+approval|with\s+editor|under\s+review|peer\s+review|in\s+review|editor\s+(assignment|assigned|invited)|required\s+reviews?\s+completed|reviews?\s+completed|decision\s+(in\s+process|made|pending)|revision\s+(submitted|requested|received)|accepted|rejected|declined|withdrawn|published|in\s+production|production)$/i;

  var UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
  // 详情页 URL 自带的稿件 UUID（如 Snapp 的 /submission-details/<uuid>）
  var DETAIL_UUID_URL_RE = /\/(?:submission|manuscript)[a-z-]*\/(?:details\/)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
  // EXG-D-26-02833 这类出版社编号
  var CODE_ID_RE = /\b[A-Z]{1,15}(?:[-_/][A-Z0-9]{1,20}){2,8}\b/;
  var LABELLED_ID_RE = /(?:submission|manuscript|article|reference|tracking)\s*(?:id|number|no\.?)?\s*[:：]\s*([A-Za-z0-9][A-Za-z0-9._/-]{3,79})/i;
  var LAST_UPDATE_RE = /last\s+(?:update[d]?|status\s+change)\s*[:：]?\s*([A-Za-z0-9,\s/.:\-]{4,40})/i;
  var SNAPP_PROGRESS_HEADING_RE = /^(?:progress so far|目前进展|目前進展|目前进度|目前進度|迄今进展|迄今進展|截至目前的进展|截至目前的進展)\s*[:：]?$/i;
  var SNAPP_STEPS = [
    ['submitted', /^(?:submission received|submitted|收到投稿|已收到投稿|已收到您的投稿|已投稿|收到稿件|已收到稿件)$/i],
    ['technical-check', /^(?:technical checks?|quality checks?|技术审核|技術審核|技术审查|技術審查|技术检查|技術檢查)$/i],
    ['with-editor', /^(?:editorial assignment|editor assignment|editor assigned|with (?:the )?editor|编辑分配|編輯分配|分配编辑|分配編輯|与编辑沟通|與編輯溝通|编辑处理|編輯處理|编辑审阅|編輯審閱)$/i],
    ['under-review', /^(?:peer review|under review|in review|同行评审|同行評審|同行审查|同行審查|同侪审查|同儕審查|审稿中|審稿中)$/i],
    ['decision', /^(?:decision|decision in process|editorial decision|编辑决定|編輯決定|等待决定|等待決定|决定中|決定中)$/i],
    ['revision', /^(?:revision requested|revision required|revise|revision|要求修回|需要修订|需要修訂|修回|修订|修訂)$/i],
    ['accepted', /^(?:accepted|in production|已录用|已錄用|已接受|制作中|製作中)$/i],
    ['rejected', /^(?:rejected|declined|已拒稿|拒稿|已拒绝|已拒絕)$/i],
    ['withdrawn', /^(?:withdrawn|已撤稿|撤稿)$/i],
    ['published', /^(?:published|已出版|已发表|已發表)$/i]
  ];
  var snappProgressSource = 'snapp-progress';

  function snappUrl(value) {
    try {
      var url = new URL(value);
      if (/^(?:snapp|submission)[a-z0-9-]*\.springernature\.com$/i.test(url.hostname)) return url;
    } catch (e) { /* 缺少可识别的 Snapp 地址 */ }
    return null;
  }

  function snappLabel(text) {
    var label = norm(text).replace(/^[✓✔☑●○◉◯•\s]+/, '');
    return /[一-鿿]/.test(label) ? label.replace(/\s+/g, '') : label;
  }

  function findSnappSteps(region, heading) {
    var nodes = region.querySelectorAll('li,div,p,span,dd,dt,strong,b,font');
    var items = [];
    for (var i = 0; i < nodes.length && i < 1000; i++) {
      var node = nodes[i];
      if (heading.contains(node) || (items.length && items[items.length - 1].el.contains(node))) continue;
      var label = snappLabel(node.textContent);
      var match = SNAPP_STEPS.find(function (step) { return step[1].test(label); });
      if (!match || isHiddenInTree(node)) continue;
      var current = Boolean(node.querySelector('[aria-current]:not([aria-current="false"]):not([aria-current=""])'));
      for (var item = node; item && item !== region; item = item.parentElement) {
        var aria = item.getAttribute('aria-current');
        if (aria && aria !== 'false') { current = true; break; }
      }
      items.push({ el: node, text: label, stage: match[0], current: current });
    }
    return items;
  }

  function readSnappProgress(doc, opts) {
    if (!snappUrl(opts && opts.url)) return null;
    var headings = doc.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"],div,p,span,strong');
    for (var i = 0; i < headings.length && i < 3000; i++) {
      var heading = headings[i];
      if (!SNAPP_PROGRESS_HEADING_RE.test(snappLabel(heading.textContent)) || isHiddenInTree(heading)) continue;
      for (var region = heading.parentElement, up = 0; region && region !== doc.body && up < 4; region = region.parentElement, up++) {
        var steps = findSnappSteps(region, heading);
        if (!steps.length) continue;
        var current = steps.filter(function (step) { return step.current; });
        if (current.length > 1) break;
        // This Snapp section only shows stages the submission has reached.
        var active = current[0] || steps[steps.length - 1];
        return { text: MTStages.CANONICAL[active.stage], source: snappProgressSource, steps: steps, label: active.text };
      }
    }
    return null;
  }

  function statusDay(text) {
    var match = String(text || '').match(/\b\d{4}\s*(?:年|[-/])\s*\d{1,2}\s*(?:月|[-/])\s*\d{1,2}\s*日?|\b(?:\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{4})\b/i);
    if (!match) return '';
    var value = match[0].trim();
    if (/^\d{4}/.test(value)) {
      value = value.match(/\d+/g).map(function (part) { return part.padStart(2, '0'); }).join('-');
    }
    var timestamp = Date.parse(/^\d{4}-/.test(value) ? value : value + ' UTC');
    return Number.isFinite(timestamp) ? new Date(timestamp).toISOString().slice(0, 10) : '';
  }

  function findSnappStatusDay(doc) {
    var nodes = doc.querySelectorAll('div,span,p,dt,dd,time,strong,b');
    for (var i = 0; i < nodes.length && i < 3000; i++) {
      var node = nodes[i];
      var text = norm(node.textContent);
      if (text.length > 85 || !/last\s+(?:update[d]?|status\s+change)|(?:上次|最近|最后|最後)\s*更新/i.test(text)) continue;
      var date = statusDay(text) || (node.nextElementSibling && statusDay(node.nextElementSibling.textContent));
      if (!date && node.parentElement && norm(node.parentElement.textContent).length <= 120) {
        date = statusDay(node.parentElement.textContent);
      }
      if (date) return date;
    }
    return '';
  }

  var GENERIC_TITLE_SET = [
    'current status', 'manuscript status', 'submission details', 'submission history',
    'progress so far', 'your submission', 'my submissions', 'my projects',
    'submissions being processed', 'revisions being processed', 'author main menu',
    'editorial manager', 'springer nature snapp', 'notifications', 'need help',
    'need help?', 'type', 'review', 'article', 'manuscript', 'title', 'journal',
    'home', 'menu', 'overview', 'my frontiers', 'in preparation', 'review forum',
    'enter review forum', 'enter production forum', 'continue submission',
    'my inbox', 'actions', 'learn about our submission process'
  ];

  function isDateOnly(t) {
    return (
      /^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(t) ||
      /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{4}$/i.test(t) ||
      /^\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{4}$/i.test(t) ||
      /^\d{1,2}[-/]\d{1,2}[-/]\d{4}$/.test(t)
    );
  }

  // 作者菜单/目录页的栏目词，不是稿件状态（曾把 “Revisions” 当成状态）
  // Snapp 作者面板的“分类”标签，不是稿件状态（“Published work”曾把返修稿件误判成出版）
  var CATEGORY_LABEL_RE = /^published\s+work$|^action\s+needed$|^needs?(\s+your)?\s+attention$|^in\s+progress$|^awaiting\s+your\s+response$/i;

  var MENU_TEXT_RE = /^(?:new\s+|incomplete\s+)?(?:submissions?|revisions?)$|^completed$|^declined(?:\s+revisions?)?$|^submit\s+new\s+manuscript$|^(?:new\s+|incomplete\s+)?(?:submissions?|revisions?)\s+(?:being\s+(?:processed|revised)|sent\s+back\s+to\s+author|needing\s+revision|waiting\s+for\s+author'?s?\s+approval|with\s+a\s+decision|needing\s+attention)(\s*\(\d+\))?$/i;

  function isConsentAction(text) {
    var value = norm(text).replace(/[|,;:•·]+/g, ' ').replace(/\s+/g, ' ').trim();
    var actions = /^(?:(?:(?:reject|accept|allow|decline) all(?: cookies)?|confirm (?:my )?choices|(?:manage|save) (?:my )?(?:cookie )?preferences|cookie (?:settings|preferences|consent))(?:\s+|$))+$/i;
    return actions.test(value) ||
      (/\bconfirm (?:my )?choices\b/i.test(value) && /\b(?:reject all|accept all|cookie preferences|cookie consent)\b/i.test(value));
  }

  function isAccountControlId(id) {
    return /^(?:CREATE_(?:AN_)?ACCOUNT|RESET_PASSWORD|FORGOT_PASSWORD|LOG_IN|LOGIN|SIGN_IN|REGISTER)(?:_\d+)?$/i.test(norm(id));
  }

  function isPageNotice(title) {
    var text = norm(title).replace(/^[⚠️!\s]+/, '');
    return /^please add this site to your pop[- ]?up blocker exception list[.!]?$/i.test(text) ||
      /^blocking pop[- ]?ups on this site may prevent\s/i.test(text);
  }

  function hasPageUiFields(record) {
    return isAccountControlId(record.id) || isPageNotice(record.title) || isConsentAction(record.status);
  }

  function isLegacyPageRecord(record) {
    // Require both a control ID and an independent UI clue before retiring a saved record.
    return isAccountControlId(record.id) && (isPageNotice(record.title) || isConsentAction(record.status));
  }

  function looksLikeStatusText(t) {
    if (!t || t.length < 8 || t.length > 240) return false;
    if (STEP_LABEL_RE.test(t)) return false;
    if (isDateOnly(t)) return false;
    var core = t.replace(/\s*\(\d{1,5}\)\s*$/, '').trim(); // 剥掉菜单计数 “(0)”
    if (MENU_TEXT_RE.test(core)) return false;
    if (CATEGORY_LABEL_RE.test(core)) return false;
    if (isConsentAction(core)) return false;
    // 小写直接接大写（如 “receivedTechnical”）是 DOM 拼接的痕迹，不是真句子
    if (/[a-z][A-Z]/.test(t)) return false;
    return STATUS_SENTENCE_RE.test(t);
  }

  function looksLikeId(s) {
    var id = norm(s).replace(/^[#:]\s*/, '');
    return !!(
      id && id.length >= 4 && id.length <= 80 && /\d/.test(id) &&
      /^[A-Z0-9][A-Z0-9._/()-]+$/i.test(id) &&
      !isAccountControlId(id) &&
      !/^(received|submitted|status|review|decision|progress)$/i.test(id)
    );
  }

  function findIdInText(text) {
    var labelled = text.match(LABELLED_ID_RE);
    if (labelled && looksLikeId(labelled[1])) return labelled[1];
    // 只接受出版社编号格式（EXG-D-26-02833 等）；裸 UUID 不采信——
    // EM 等页面的隐藏元素常含随机 GUID，曾把菜单页拼成假稿件
    var codes = text.match(new RegExp(CODE_ID_RE.source, 'g')) || [];
    for (var i = 0; i < codes.length; i++) {
      if (looksLikeId(codes[i])) return codes[i];
    }
    return '';
  }

  // 隐藏弹窗/工具条的按钮词组合（“Error Close OK”）不是论文标题
  var UI_SOUP_RE = /^(error|close|ok|cancel|save|submit|continue|back|next|done|yes|no|alert|warning|notice|success|print|search|help|log\s?out|home|menu|loading|please\s+wait)(\s+(error|close|ok|cancel|save|submit|continue|back|next|done|yes|no|alert|warning|notice|success|print|search|help|log\s?out|home|menu|loading|please\s+wait))*$/i;

  function looksLikeTitleText(t) {
    if (!t || t.length < 12 || t.length > 300) return false;
    if (GENERIC_TITLE_SET.indexOf(t.toLowerCase()) !== -1) return false;
    if (UI_SOUP_RE.test(t.trim())) return false;
    if (isPageNotice(t)) return false;
    // Cookie/隐私同意弹窗的标题（如 OneTrust 的 “Privacy Preference Center”）
    if (/privacy\s+preference|cookie\s+(policy|notice|settings|preferences|banner)|consent\s+(manager|center|notice)|manage\s+cookies/i.test(t)) return false;
    if (isDateOnly(t) || looksLikeId(t) === t) return false;
    // 整句就是一个状态短语（“Technical check”“We've received...”）不是标题；
    // 长论文标题里碰巧含状态词（如 “...accepted by...”）无妨
    if (
      looksLikeStatusText(t) &&
      (t.split(/\s+/).length <= 8 || /\b(we (have|'ve|re)|has been|is being|are being|currently|your (manuscript|submission))\b/i.test(t))
    ) return false;
    if (!/[A-Za-z\u4e00-\u9fff]/.test(t)) return false;
    if (/^(keywords?|abstract|received on|edited by|download|supplementary|view\s)/i.test(t)) return false;
    return t.split(/\s+/).length >= 3 || /[\u4e00-\u9fff]{6,}/.test(t);
  }

  // 把元素文本按换行/圆点/句子边界切成小块，再逐块规范化
  function rawPieces(el) {
    var raw = el.textContent || '';
    if (!raw || raw.length > 6000) return [];
    var arr = raw.split(/\n+|[•·|]|(?:(?<=[.!?])\s+)/);
    var out = [];
    for (var i = 0; i < arr.length && i < 80; i++) {
      var p = norm(arr[i]);
      if (p) out.push(p);
    }
    return out;
  }

  // 裸步骤判定：容忍 ✓/• 等图标前缀（如 “✓Submission received”）
  function isBareStep(t) {
    var core = norm(t).replace(/^[^A-Za-z0-9一-鿿]+/, '');
    return BARE_STEP_RE.test(core) || BARE_STEP_RE.test(t);
  }

  // 容器文本碎片：先取各子元素的整段文本（h2 状态句不会和标签黏在一起），
  // 再补上按空白/句子切分的碎片
  function containerPieces(node) {
    var out = [];
    var kids = node.children || [];
    for (var i = 0; i < kids.length; i++) {
      var t = norm(kids[i].textContent);
      if (t) out.push(t);
    }
    return out.concat(rawPieces(node));
  }

  // 从一个元素的文本里取出状态句（逐块匹配；裸步骤名降级为兜底）
  function statusFromElement(el) {
    var pieces = rawPieces(el);
    var bare = '';
    for (var i = 0; i < pieces.length; i++) {
      var p = pieces[i];
      // “CURRENT STATUSWith editor”这类黏连块：剥掉标签前缀再判断
      var mm = p.match(/current\s*status\s*[:：]?/i);
      if (mm) p = norm(p.slice(mm.index + mm[0].length));
      if (!p || !looksLikeStatusText(p)) continue;
      if (!isBareStep(p)) return p.slice(0, 240);
      if (!bare) bare = p;
    }
    if (bare) return bare.slice(0, 240);
    var whole = norm(el.textContent);
    if (whole && whole.length <= 120 && looksLikeStatusText(whole) && !/current\s*status/i.test(whole)) {
      return whole;
    }
    return '';
  }

  // “CURRENT STATUS”标签识别：看自身文本，也看 aria-label / data-label
  function isStatusLabel(el) {
    if (/^(current\s*)?status$/i.test(norm(el.textContent))) return true;
    var a = '';
    try {
      a = (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('data-label') || '');
    } catch (e) { /* 忽略 */ }
    return /^current\s*status$/i.test(norm(a));
  }

  // 返回 { text, source }：source 标记来源，供诊断用。
  // 核心模型：状态卡的完整句子是主来源；进度条只在两种情况下使用——
  // 1) 句子是“已通过某阶段”的里程碑（passed/cleared）时，查进度条里该阶段的
  //    下一步骤作为当前状态（如“已通过技术审查” → 进度条的下一项）；
  // 2) 页面上没有状态句时，按标记猜进度条当前步骤（aria-current / 类名 / 打勾）。
  // 进度条包含未来步骤，绝不拿“最后一个步骤”当当前状态。
  function findStatusInDOM(doc) {
    var i, j, k, s;
    var sentence = null;
    var bares = [];
    var seenBare = Object.create(null);
    function hold(t, source) {
      var key = t.toLowerCase();
      if (!seenBare[key]) {
        seenBare[key] = true;
        bares.push({ text: t.slice(0, 240), source: source });
      }
    }
    function addSentence(text, source) {
      if (!sentence && text) sentence = { text: text.slice(0, 240), source: source };
    }
    // a) “CURRENT STATUS”标签邻近的文本（最可靠）
    var labelEls = doc.querySelectorAll('span,div,p,dt,td,th,label,h1,h2,h3,h4,h5,h6,strong,b');
    for (i = 0; i < labelEls.length && i < 4000; i++) {
      if (!isStatusLabel(labelEls[i])) continue;
      var node = labelEls[i];
      for (var up = 0; up < 3 && node.parentElement; up++) {
        node = node.parentElement;
        var pieces = containerPieces(node);
        for (var pi = 0; pi < pieces.length; pi++) {
          var p = pieces[pi];
          if (!p) continue;
          if (/current\s*status/i.test(p)) {
            // 标签和值黏在同一块里（无空白分隔）：取标签后面的部分
            var mm = p.match(/current\s*status\s*[:：]?/i);
            var after = mm ? norm(p.slice(mm.index + mm[0].length)) : '';
            if (after && looksLikeStatusText(after)) {
              if (isBareStep(after)) hold(after, 'label-bare');
              else return { text: after.slice(0, 240), source: 'label' };
            }
            continue;
          }
          if (!looksLikeStatusText(p)) continue;
          if (isBareStep(p)) hold(p, 'label-bare');
          else {
            addSentence(p, 'label');
            break;
          }
        }
        if (sentence) break;
      }
      if (sentence) break;
    }
    // b) class / data-testid 带 status 的元素
    var els = doc.querySelectorAll("[data-testid*='status' i],[class*='status' i]");
    for (j = 0; j < els.length && j < 800; j++) {
      s = statusFromElement(els[j]);
      if (!s) continue;
      if (isBareStep(s)) hold(s, 'class-bare');
      else addSentence(s, 'class');
    }
    // c) 标题类元素
    var heads = doc.querySelectorAll('h1,h2,h3,h4');
    for (k = 0; k < heads.length && k < 200; k++) {
      s = statusFromElement(heads[k]);
      if (!s) continue;
      if (isBareStep(s)) hold(s, 'heading-bare');
      else addSentence(s, 'heading');
    }
    // d) 逐块元素扫描兜底（比整页文本更不容易把不同块拼成一句）
    if (doc.body) {
      var blocks = doc.body.querySelectorAll('p,div,li,td,dd,dt,span,h1,h2,h3,h4,h5,h6');
      for (i = 0; i < blocks.length && i < 3000; i++) {
        s = statusFromElement(blocks[i]);
        if (!s) continue;
        if (isBareStep(s)) hold(s, 'body-bare');
        else {
          addSentence(s, 'body');
          break;
        }
      }
    }

    // 1) 有状态句：默认直接采用；里程碑句（passed 等）说明该阶段已完成，
    //    实际阶段要往后查。优先用进度条上带标记的“当前步骤”（aria-current /
    //    current 类 / 唯一加粗 / 打勾后第一个），且只允许向前跳；
    //    没有标记时退回“匹配阶段的下一步”，最后用固定阶段后继兜底。
    if (sentence) {
      if (/\b(passed|cleared|completed|finished)\b/i.test(sentence.text)) {
        var st = MTStages.stageKeyOf(sentence.text);
        var stOrder = MTStages.ORDER[st] || 0;
        var pinfo = collectProgressInfo(doc);
        var steps = pinfo.items;
        var clean = [];
        for (var ci = 0; ci < steps.length; ci++) {
          var a = steps[ci].text.toLowerCase();
          var b = sentence.text.toLowerCase();
          if (a === b || b.indexOf(a) !== -1 || a.indexOf(b) !== -1) continue;
          clean.push(steps[ci]);
        }
        var marked = clean.length ? guessCurrentFromSteps(clean) : '';
        if (marked && (MTStages.ORDER[MTStages.stageKeyOf(marked)] || 0) > stOrder) {
          return { text: marked, source: 'bar-current' };
        }
        // “Progress so far”类进度条只渲染已到达步骤：最后一项即当前阶段
        if (pinfo.reachedOnly && clean.length) {
          var lastText = clean[clean.length - 1].text;
          if ((MTStages.ORDER[MTStages.stageKeyOf(lastText)] || 0) > stOrder) {
            return { text: lastText, source: 'bar-last-reached' };
          }
        }
        var idx = -1;
        for (i = 0; i < clean.length; i++) {
          if (MTStages.stageKeyOf(clean[i].text) === st) { idx = i; break; }
        }
        if (idx >= 0 && clean[idx + 1] && isBareStep(clean[idx + 1].text)) {
          return { text: clean[idx + 1].text, source: 'milestone-next' };
        }
        var succ = MTStages.SUCCESSOR[st];
        if (succ) return { text: MTStages.CANONICAL[succ], source: 'milestone-successor' };
      }
      return sentence;
    }
    // 2) 无状态句：先按标记猜当前步骤；“只显示已到达步骤”的进度条
    //    直接取最后一项；都取不到就不产出状态（宁缺毋错）
    var pinfo2 = collectProgressInfo(doc);
    if (pinfo2.items.length) {
      var g = guessCurrentFromSteps(pinfo2.items);
      if (g) return { text: g, source: 'progress' };
      if (pinfo2.reachedOnly) {
        return { text: pinfo2.items[pinfo2.items.length - 1].text, source: 'bar-last-reached' };
      }
    }
    // 3) 裸步骤名兜底：状态标签/class 附近的可信；正文里的裸步骤名只在
    //    页面没有进度条时才使用（有进度条但判断不出当前步骤时，宁可不出状态）
    var anchored = [];
    for (i = 0; i < bares.length; i++) {
      if (bares[i].source !== 'body-bare') anchored.push(bares[i]);
    }
    if (anchored.length) return anchored[0];
    if (!pinfo2.items.length && bares.length) return bares[0];
    return { text: '', source: 'none' };
  }

  function findTitleInDOM(doc, excludeTexts) {
    var els = doc.querySelectorAll("[data-testid*='title' i],[class*='title' i],h1,h2,h3,h4,strong,a");
    var best = '';
    var bestScore = -1;
    var rendered = docHasLayout(doc);
    for (var i = 0; i < els.length && i < 3000; i++) {
      if (rendered && isHiddenInTree(els[i])) continue; // 隐藏弹窗里的“标题”不参与
      var t = norm(els[i].textContent);
      if (!looksLikeTitleText(t) || excludeTexts.indexOf(t) !== -1) continue;
      var score = 0;
      var tag = els[i].tagName;
      if (tag === 'H1') score += 90;
      else if (tag === 'H2') score += 50;
      else if (tag === 'H3' || tag === 'H4') score += 30;
      var cls = String(els[i].className || '');
      var testid = String((els[i].getAttribute && els[i].getAttribute('data-testid')) || '');
      if (/title/i.test(cls) || /title/i.test(testid)) score += 60;
      if (/journal|snapp|springer|frontiers|nature portfolio/i.test(t)) score -= 80;
      // 期刊名形态：以出版词结尾且较短（如 “Current Obesity Reports”“Hypertension Research”）。
      // 论文标题极少这样收尾（...ready for prime time? 之类），重罚避免期刊名抢过真标题。
      var words = t.split(/\s+/);
      if (words.length <= 8 && /(reports?|journals?|letters?|reviews?|medicine|medical|sciences?|research|care|oncology|surgery|biology|physics|chemistry|therapy|therapeutics|metrics|forums?|practice|urologia|cardiology|diabetologia|genetics|imaging|methods|protocols?|today|week|alerts?)\.?$/i.test(t)) score -= 80;
      if (score > bestScore) {
        bestScore = score;
        best = t;
      }
    }
    return best;
  }

  function findJournalInDOM(doc, title) {
    var els = doc.querySelectorAll("[class*='journal' i],[data-testid*='journal' i],header h1,header h2,header h3");
    for (var i = 0; i < els.length && i < 200; i++) {
      var t = norm(els[i].textContent);
      if (!t || t === title || t.length > 120 || looksLikeStatusText(t)) continue;
      if (/springer nature snapp|^(springer nature|springer|nature)$/i.test(t)) continue;
      return t;
    }
    return '';
  }

  // 在 DOM 里找 “<dt>Submission ID</dt><dd>XXX</dd>” 这类标签配对的编号
  function findLabelledIdInDOM(root) {
    var els = root.querySelectorAll('dt,th,label,span,div,p,strong,b,td');
    for (var i = 0; i < els.length && i < 4000; i++) {
      if (!/^(?:(?:submission|manuscript|article|reference|tracking)\s*(?:id|number|no\.?|#)?|(?:投稿|稿件|文章)\s*(?:编号|編號|号码|號碼|ID))\s*[:：]?$/i.test(norm(els[i].textContent))) continue;
      var sib = els[i].nextElementSibling;
      if (sib) {
        var v = norm(sib.textContent);
        if (looksLikeId(v) && !/^(submission|manuscript|article|reference|tracking)\s*(id|number|no)/i.test(v)) return v;
      }
      var pSib = els[i].parentElement && els[i].parentElement.nextElementSibling;
      if (pSib) {
        var v2 = norm(pSib.textContent);
        if (looksLikeId(v2) && !/^(submission|manuscript|article|reference|tracking)\s*(id|number|no)/i.test(v2)) return v2;
      }
    }
    return '';
  }

  // 列表页卡片的候选容器选择器
  var CONTAINER_SELECTOR = "div[class*='submission' i],div[class*='manuscript' i],div[class*='card' i],li,article,[role='row']";

  // 容器内可用的稿件号：标签配对 → 文本正则 → 链接里的详情页 UUID
  function findIdInContainer(box, text) {
    var id = findLabelledIdInDOM(box) || findIdInText(text);
    if (id) return id;
    var links = box.querySelectorAll('a[href]');
    for (var i = 0; i < links.length && i < 10; i++) {
      var hm = (links[i].getAttribute('href') || '').match(DETAIL_UUID_URL_RE);
      if (hm) return hm[1];
    }
    return '';
  }

  // 列表页判定：至少两个容器同时具备“状态 + 稿件号”才算，
  // 避免把详情页的状态卡片和进度侧栏误判成多条记录
  function looksLikeListPage(doc) {
    var containers = doc.querySelectorAll(CONTAINER_SELECTOR);
    var hits = 0;
    for (var i = 0; i < containers.length && i < 200; i++) {
      if (!statusFromElement(containers[i])) continue;
      var text = norm(containers[i].textContent);
      if (text.length > 3000) continue;
      if (findIdInContainer(containers[i], text)) {
        hits++;
        if (hits >= 2) return true;
      }
    }
    return false;
  }

  // 列表页：每个卡片容器提取一条记录
  function parseListCards(doc) {
    var out = [];
    var seen = Object.create(null);
    var containers = doc.querySelectorAll(CONTAINER_SELECTOR);
    for (var i = 0; i < containers.length && i < 500; i++) {
      var box = containers[i];
      var text = norm(box.textContent);
      if (!text || text.length > 3000) continue;
      var status = statusFromElement(box);
      if (!status) continue;
      var title = findTitleInDOM(box, [status]);
      if (!title) continue;
      var id = findIdInContainer(box, text);
      if (!id) continue;
      var key = id.toLowerCase() + '|' + title.toLowerCase();
      if (seen[key]) continue;
      seen[key] = true;
      out.push({ id: id, title: title, status: status, dateSubmitted: '', statusDate: '', listCapture: true });
    }
    return out;
  }

  // 作者主菜单/目录页（Editorial Manager / ScholarOne 的 Author Main Menu 等）：
  // 只有栏目链接和计数，不该产出记录
  function looksLikeMenuPage(doc) {
    if (!doc || !doc.body) return false;
    var t = norm(doc.body.textContent).slice(0, 60000);
    var hits = 0;
    if (/submissions?\s+being\s+processed/i.test(t)) hits++;
    if (/revisions?\s+being\s+processed/i.test(t)) hits++;
    if (/submit\s+new\s+manuscript/i.test(t)) hits++;
    if (/submissions?\s+(needing\s+revision|waiting\s+for\s+author)/i.test(t)) hits++;
    if (/submissions?\s+with\s+a\s+decision/i.test(t)) hits++;
    if (/^(new\s+submissions?|revisions?|completed)\s*$/im.test(t)) hits++;
    if (hits >= 2) return true;
    // 菜单计数括号密度：(0) (1) (0) …
    var counts = t.match(/\(\d{1,5}\)/g) || [];
    return counts.length >= 4;
  }

  function parseCardsFromDocument(doc, opts) {
    if (!doc || !doc.body) return [];
    if (looksLikeMenuPage(doc)) return [];
    if (!looksLikeListPage(doc)) {
      var single = parseDetailCard(doc, opts);
      if (single.length) return single;
    }
    return parseListCards(doc);
  }

  // 详情页：整页视作一篇稿件的卡片
  function parseDetailCard(doc, opts, progress) {
    opts = opts || {};
    if (!doc || !doc.body) return [];

    var st = progress || findStatusInDOM(doc);
    var status = st.text;
    if (!status) return [];
    var title = findTitleInDOM(doc, [status]);
    if (!title && !progress) return [];

    var bodyText = norm(doc.body.textContent).slice(0, 120000);
    var rawBody = (doc.body.textContent || '').slice(0, 120000);
    var id = '';
    var detail = (opts.url || '').match(DETAIL_UUID_URL_RE);
    if (!detail && progress) {
      var urlId = snappUrl(opts.url).pathname.match(UUID_RE);
      if (urlId) detail = [urlId[0], urlId[0]];
    }
    // 优先页面里的展示编号：先 DOM 标签配对（Submission ID ▸ 值），再带冒号的文本，最后详情页 URL 里的 UUID
    id = findLabelledIdInDOM(doc);
    if (!id) {
      var labelled = bodyText.match(LABELLED_ID_RE);
      if (labelled && looksLikeId(labelled[1])) id = labelled[1];
    }
    if (!id && detail) id = detail[1];
    if (!id && !progress) id = findIdInText(bodyText);
    if (!id) return [];

    // “Last update: 23 October 2026”——在原始文本（保留换行）上按行取
    var statusDate = progress ? findSnappStatusDay(doc) : '';
    if (!progress) {
      var lu = rawBody.match(/last\s+(?:update[d]?|status\s+change)\s*[:：]\s*([^\n.]{4,60})/i);
      if (lu) statusDate = norm(lu[1]).slice(0, 40);
    }

    return [{
      id: id,
      aliases: detail && detail[1].toLowerCase() !== id.toLowerCase() ? [detail[1]] : [],
      title: title,
      status: status,
      statusSource: progress ? progress.source : '',
      dateSubmitted: '',
      statusDate: statusDate,
      journalFromPage: findJournalInDOM(doc, title),
      detailCapture: !progress
    }];
  }

  // ---- 布局辅助：判断文档是否真实渲染过（DOMParser 文档没有布局）----
  function docHasLayout(doc) {
    try {
      if (!doc.body || !doc.body.getBoundingClientRect) return false;
      var r = doc.body.getBoundingClientRect();
      return r.width > 0 || r.height > 0;
    } catch (e) { return false; }
  }

  // 元素或其祖先被隐藏（display:none / visibility:hidden）
  function isHiddenInTree(el) {
    var n = el;
    for (; n && n.nodeType === 1; n = n.parentElement) {
      try {
        if (n.hasAttribute('hidden') || n.getAttribute('aria-hidden') === 'true' ||
            (n.style && (n.style.display === 'none' || n.style.visibility === 'hidden'))) return true;
        var view = n.ownerDocument && n.ownerDocument.defaultView;
        var st = view && view.getComputedStyle ? view.getComputedStyle(n) : null;
        if (st && (st.display === 'none' || st.visibility === 'hidden')) return true;
      } catch (e) { return false; }
    }
    return false;
  }

  var AUTH_ROUTE_RE = /^(?:log[-_ ]?in|sign[-_ ]?in|sso|reset[-_ ]?password|forgot[-_ ]?password|create[-_ ]?(?:an[-_ ]?)?account|register|registration)(?:\.(?:aspx?|html?|php|cgi))?$/i;

  function isAuthenticationUrl(value) {
    try {
      var url = new URL(value);
      if (url.pathname.split('/').some(function (segment) { return AUTH_ROUTE_RE.test(segment); })) return true;
      for (var entry of url.searchParams) {
        if (/^(?:action|mode|page)$/i.test(entry[0]) && AUTH_ROUTE_RE.test(entry[1])) return true;
      }
    } catch (e) { /* No usable page URL. */ }
    return false;
  }

  function hasVisibleField(container, selector) {
    return Array.prototype.some.call(container.querySelectorAll(selector), function (field) {
      return field.type !== 'hidden' && !field.disabled && !isHiddenInTree(field);
    });
  }

  function looksLikeAuthentication(doc, opts) {
    if (isAuthenticationUrl(opts && opts.url)) return true;
    var forms = doc.querySelectorAll('form,[role="form"]');
    var password = 'input[type="password"],input[autocomplete="current-password"],input[autocomplete="new-password"]';
    var identity = 'input[autocomplete="username"],input[type="email"],input[name*="user" i],input[id*="user" i],input[name*="login" i]';
    var action = /^(?:log\s*in|sign\s*in|create\s+(?:an\s+)?account|register|reset\s+password|send\s+(?:a\s+)?(?:password\s+)?reset\s+link|登录|登入|登錄|注册|註冊|重置密码|重設密碼)$/i;
    for (var i = 0; i < forms.length; i++) {
      var hasPassword = hasVisibleField(forms[i], password);
      var hasIdentity = hasVisibleField(forms[i], identity);
      if (hasPassword && hasIdentity) return true;
      if (!hasPassword && !hasIdentity) continue;
      var controls = forms[i].querySelectorAll('button,input[type="submit"],input[type="button"],[role="button"]');
      for (var j = 0; j < controls.length; j++) {
        var control = controls[j];
        var label = norm(control.textContent) || norm(control.getAttribute('value')) || norm(control.getAttribute('aria-label'));
        if (action.test(label) && !isHiddenInTree(control)) return true;
      }
    }
    if (!hasVisibleField(doc, password)) return false;
    return visibleTextMatch(doc, /^(?:log\s*in|sign\s*in|reset\s+password|create\s+(?:an\s+)?account|登录|登入|登錄|重置密码|重設密碼)\s*$/i);
  }

  // 在可见元素文本里找匹配（无布局文档则全部视为可见）
  function visibleTextMatch(doc, re) {
    var rendered = docHasLayout(doc);
    var els = doc.querySelectorAll('div,span,p,button,a,li,td,h1,h2,h3,h4,label,section,footer,header,aside,main');
    for (var i = 0; i < els.length && i < 3000; i++) {
      var t = norm(els[i].textContent);
      if (!t || t.length > 300 || !re.test(t)) continue;
      if (rendered && isHiddenInTree(els[i])) continue;
      return true;
    }
    return false;
  }

  // 投稿向导页（ScholarOne 的 Step 1/2… 表单）：只填写不追踪
  // 返修稿草稿编辑页（S1 的 “Revised Manuscripts in Draft”）：填写中，尚无状态可追。
  // 注意：S1 仪表盘每个页面的侧栏都有 “Revised Manuscripts in Draft” 导航链接，
  // 只看这个文字会把状态页也拦掉；必须同时出现草稿编辑页特有的说明文字。
  function looksLikeDraftEditor(doc) {
    if (!visibleTextMatch(doc, /manuscripts?\s+in\s+draft/i)) return false;
    return visibleTextMatch(doc, /prior\s+to\s+submitting\s*,?\s*please/i);
  }

  function looksLikeWizard(doc) {
    if (!doc || !doc.body) return false;
    var t = norm(doc.body.textContent).slice(0, 60000);
    if (!/save\s*(&|and)\s*continue/i.test(t) && !/step\s*[1-9]\s*[:-]/i.test(t)) return false;
    return (
      visibleTextMatch(doc, /step\s*[1-9]\s*[:-]\s*(type|files|review|upload|approve|submit|details?|editors?|comments?|preview)/i) ||
      visibleTextMatch(doc, /save\s*(&|and)\s*continue/i)
    );
  }

  // 可见文本中“同意相关”内容的最大块长度
  function consentTextLength(doc) {
    var els = doc.querySelectorAll('div,span,p,button,a,li,section,footer,header,aside');
    var maxLen = 0;
    for (var i = 0; i < els.length && i < 3000; i++) {
      if (isHiddenInTree(els[i])) continue;
      var t = norm(els[i].textContent);
      if (!t || !/cookie|consent|reject\s+all|accept\s+all|choices|privacy/i.test(t) || t.length > 500) continue;
      if (t.length > maxLen) maxLen = t.length;
    }
    return maxLen;
  }

  // Cookie 同意框/弹窗页：可见文本里有同意按钮，且同意内容占可见文本的相当比例。
  // 完整状态页即使带 Cookie 横幅/隐藏组件 DOM（占比很低）也不受影响。
  function looksLikeConsent(doc) {
    if (!doc || !doc.body) return false;
    if (!visibleTextMatch(doc, /reject\s+all|accept\s+all|confirm\s+my\s+choices/i)) return false;
    if (!visibleTextMatch(doc, /cookie|consent|choices|privacy/i)) return false;
    var total = norm(doc.body.textContent).length;
    if (!total) return false;
    return consentTextLength(doc) >= total * 0.3;
  }

  // 浏览器整页翻译检测：翻译时文本被包进 <font style="vertical-align: inherit">。
  // 注意：<html> 上的 translated-* 类会在单页应用里残留（翻译过一次，站内切换
  // 到其他稿件也不会清除，哪怕内容是纯英文），所以只认真实翻译证据——
  // 当前内容里存在足够多的 <font> 包装节点。翻译页的标题/状态都是机器翻译
  // 文本不走通用启发式；Snapp 的进度侧栏由独立的双语规则识别。
  function isTranslatedPage(doc) {
    try {
      var fonts = doc.querySelectorAll('font[style*="vertical-align"]');
      if (fonts.length >= 10) return true;
    } catch (e) { /* 忽略 */ }
    return false;
  }

  function scanDocument(doc, opts) {
    var results = [];
    if (looksLikeAuthentication(doc, opts)) return { manuscripts: [], blockedPage: 'authentication' };
    if (looksLikeMenuPage(doc)) return { manuscripts: [], blockedPage: 'menu' };
    if (looksLikeWizard(doc)) return { manuscripts: [], blockedPage: 'wizard' };
    if (looksLikeDraftEditor(doc)) return { manuscripts: [], blockedPage: 'draft-editor' };
    var snappProgress = readSnappProgress(doc, opts);
    if (snappProgress) {
      var snapp = parseDetailCard(doc, opts, snappProgress);
      if (snapp.length) return { manuscripts: snapp };
    }
    // 其他翻译布局保持原有保护，避免误把页面文本录成状态。
    if (isTranslatedPage(doc)) return { manuscripts: [], blockedPage: 'translation' };
    var tables = Array.prototype.slice.call(doc.querySelectorAll("table, [role='table'], [role='grid']"));
    for (var i = 0; i < tables.length; i++) {
      if (!isVisible(tables[i])) continue;
      var found = parseTable(tables[i]);
      for (var j = 0; j < found.length; j++) results.push(found[j]);
    }
    if (!results.length) {
      if (looksLikeConsent(doc)) return { manuscripts: [], blockedPage: 'consent' };
      // 没有表格时尝试卡片/正文布局（Snapp 详情页等）
      var cards = parseCardsFromDocument(doc, opts);
      for (var c = 0; c < cards.length; c++) results.push(cards[c]);
    }
    // 翻译中的页面（Edge 翻译不产生 <font> 包装，靠 html 类标记识别）：
    // 剔除标题或状态已被机器翻译成中文/日文/韩文的记录，
    // 但保留纯英文记录——类标记残留时正常页面不受影响
    var transMark = false;
    try {
      var htmlEl = doc.documentElement;
      if (htmlEl && /translated-(ltr|rtl|auto|ing)/i.test(String(htmlEl.className || ''))) transMark = true;
    } catch (e) { /* 忽略 */ }
    if (!transMark) {
      try {
        if (doc.querySelectorAll('font[style*="vertical-align"]').length >= 3) transMark = true;
      } catch (e) { /* 忽略 */ }
    }
    if (transMark) {
      results = results.filter(function (r) {
        return !/[一-鿿぀-ヿ가-힯]/.test((r.status || '') + ' ' + (r.title || ''));
      });
    }
    return { manuscripts: dedupe(results.filter(function (record) { return !hasPageUiFields(record); })) };
  }

  function parseManuscriptsFromDocument(doc, opts) {
    return scanDocument(doc, opts).manuscripts;
  }

  /* ---------------- JSON 策略 ---------------- */

  // 状态取值必须像一条稿件状态，避免把订单/任务等对象的 status 当成稿件
  var STATUS_HINT_RE = /review|editor|decision|submit|accept|reject|revis|quality|check|production|proof|publish|await|pending|withdraw|transfer|screen|assign|consideration|complete/i;
  // 流程步骤名之类的“伪标题”黑名单（如 Snapp/工作流里的环节对象）
  var FAKE_TITLE_RE = /^(technical|scientific|ethics|quality|format|language)\s*(check|screening|review)?$|^(corresponding|submitting)\s+author$|^reviewer\s*\d*$/i;

  function normKey(k) {
    return String(k).toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function pickString(obj, regexes) {
    var keys = Object.keys(obj);
    for (var i = 0; i < keys.length; i++) {
      var k = normKey(keys[i]);
      for (var j = 0; j < regexes.length; j++) {
        if (regexes[j].test(k)) {
          var v = obj[keys[i]];
          if (v != null && (typeof v === 'string' || typeof v === 'number')) {
            var s = String(v).trim();
            if (s !== '') return s;
          }
        }
      }
    }
    return '';
  }

  function pickIdentifier(obj, fields) {
    for (var i = 0; i < fields.length; i++) {
      var id = pickString(obj, [fields[i]]);
      if (id) return id;
    }
    return '';
  }

  // status/stage 等字段是对象时（如 { status: { name: "With Editor" } }），下钻一层取文本
  function nestedStatus(obj) {
    var keys = Object.keys(obj);
    for (var i = 0; i < keys.length; i++) {
      if (!/status|stage|decision/i.test(normKey(keys[i]))) continue;
      var v = obj[keys[i]];
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        var s = pickString(v, [/^name$/, /^label$/, /^description$/, /^status$/, /^value$/, /^title$/]);
        if (s && s.length <= 100 && STATUS_HINT_RE.test(s)) return s;
      }
    }
    return '';
  }

  // title 字段是对象时（如 { title: { text: "..." } }），下钻一层取文本
  function nestedTitle(obj) {
    var keys = Object.keys(obj);
    for (var i = 0; i < keys.length; i++) {
      if (!/title|heading/i.test(normKey(keys[i]))) continue;
      var v = obj[keys[i]];
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        var s = pickString(v, [/^text$/, /^value$/, /^name$/, /^title$/, /^plain$/, /^html$/]);
        if (s && s.length >= 8 && !/<[a-z][\s\S]*>/i.test(s)) return s; // 带标签的富文本不要
      }
    }
    return '';
  }

  function extractFromObject(obj) {
    var status = pickString(obj, [
      /^status$/, /^manuscriptstatus$/, /^workflowstatus$/, /^currentstatus$/,
      /^stage$/, /^decision$/, /^statusdetail$/
    ]);
    if (status && (status.length > 100 || !STATUS_HINT_RE.test(status))) status = ''; // 取值不像稿件状态，尝试嵌套
    if (!status) status = nestedStatus(obj);
    if (!status || status.length > 100 || !STATUS_HINT_RE.test(status)) return null;

    var title = pickString(obj, [
      /^title$/, /^manuscripttitle$/, /^articletitle$/, /^submissiontitle$/, /^displaytitle$/
    ]);
    if (!title) title = nestedTitle(obj);
    // 优先取人类可读的稿件编号（如 CUROR-D-26-00123），再退回内部 id（可能是 UUID）
    var displayId = pickIdentifier(obj, [
      /^manuscriptnumber$/, /^manuscriptno$/, /^submissionnumber$/, /^trackingnumber$/, /^msnumber$/, /^displayid$/
    ]);
    var submissionId = pickIdentifier(obj, [/^submissionid$/, /^manuscriptid$/, /^msid$/, /^trackingid$/]);
    var internalId = pickIdentifier(obj, [/^id$/, /^articleid$/, /^number$/]);
    var id = displayId || submissionId || internalId;
    if (!title && !id) return null;
    if (hasPageUiFields({ id: id, title: title, status: status })) return null;
    // “Technical Check”“Reviewer 2”这类流程步骤/角色对象即使带编号也不是稿件
    if (title && FAKE_TITLE_RE.test(title)) return null;
    // 没有编号时，标题必须足够像论文标题
    if (!id && title.length < 20) return null;

    return {
      id: id,
      aliases: [submissionId, internalId].filter(function (alias) {
        // 通用 id/number 可能是其他对象的编号。只关联明确的投稿 ID 或内部 UUID。
        return alias && alias !== id && (alias === submissionId || /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(alias));
      }),
      title: title,
      status: status,
      dateSubmitted: pickString(obj, [
        /^submit(ted)?date$/, /^datesubmit(ted)?$/, /^initialdatesubmit(ted)?$/, /^submissiondate$/, /^dateofsubmission$/, /^firstsubmit(ted)?date$/
      ]),
      statusDate: pickString(obj, [
        /^statusdate$/, /^decisiondate$/, /^dateofcurrentstatus$/, /^lastupdated(ate)?$/, /^updatedat$/, /^modifiedat$/
      ])
    };
  }

  function parseManuscriptsFromJSON(root) {
    var out = [];
    var seen = [];
    var nodeCount = 0;

    function isObj(v) { return v && typeof v === 'object'; }

    function walk(v, depth) {
      if (!isObj(v) || depth > 8 || nodeCount > 20000) return;
      nodeCount++;
      if (seen.indexOf(v) !== -1) return; // 环引用保护
      seen.push(v);
      if (Array.isArray(v)) {
        for (var i = 0; i < v.length; i++) walk(v[i], depth + 1);
        return;
      }
      var rec = extractFromObject(v);
      if (rec) out.push(rec);
      var keys = Object.keys(v);
      for (var k = 0; k < keys.length; k++) walk(v[keys[k]], depth + 1);
    }

    walk(root, 0);
    return dedupe(out);
  }

  function dedupe(list) {
    var m = Object.create(null);
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      var k = (r.id || '') + '|' + (r.title || '') + '|' + r.status;
      if (m[k]) continue;
      m[k] = true;
      out.push(r);
    }
    return out;
  }

  // 在接口响应里找期刊名（journal / journalName / journal: { name } 等），
  // 用于多期刊共享平台（如 submission.springernature.com）上显示真实期刊
  function findJournalNameInJSON(root) {
    var found = '';
    var seen = [];
    var count = 0;

    function isObj(v) { return v && typeof v === 'object'; }

    function walk(v, depth) {
      if (found || !isObj(v) || depth > 6 || count > 20000) return;
      count++;
      if (seen.indexOf(v) !== -1) return;
      seen.push(v);
      if (Array.isArray(v)) {
        for (var i = 0; i < v.length; i++) walk(v[i], depth + 1);
        return;
      }
      var keys = Object.keys(v);
      for (var k = 0; k < keys.length; k++) {
        var key = normKey(keys[k]);
        var val = v[keys[k]];
        if (/^(journal|journalname|journaltitle|journalcode|publicationname)$/.test(key)) {
          if (typeof val === 'string' && val.trim()) { found = val.trim(); return; }
          if (isObj(val) && !Array.isArray(val)) {
            var s = pickString(val, [/^name$/, /^title$/, /^code$/, /^text$/]);
            if (s) { found = s; return; }
          }
        }
      }
      for (var j = 0; j < keys.length; j++) walk(v[keys[j]], depth + 1);
    }

    walk(root, 0);
    return found && found.length <= 80 ? found : '';
  }

  // 诊断：返回解析过程的脱敏摘要（标题只报长度，编号只报类型），
  // 用于远程排查“状态识别不对”一类问题
  function diagnoseCards(doc, opts) {
    opts = opts || {};
    if (looksLikeAuthentication(doc, opts)) {
      return { authPage: true, statusSource: 'none', progressSteps: [] };
    }
    var snappProgress = readSnappProgress(doc, opts);
    var st = snappProgress || findStatusInDOM(doc);
    var title = st.text ? findTitleInDOM(doc, [st.text]) : '';
    var bodyText = doc && doc.body ? norm(doc.body.textContent).slice(0, 120000) : '';
    var id = findLabelledIdInDOM(doc);
    var idKind = id ? 'label-dom' : 'none';
    if (!id) {
      var lm = bodyText.match(LABELLED_ID_RE);
      if (lm && looksLikeId(lm[1])) { id = lm[1]; idKind = 'label-text'; }
    }
    if (!id) {
      var um = (opts.url || '').match(DETAIL_UUID_URL_RE);
      if (um) { id = um[1]; idKind = 'url-uuid'; }
    }
    if (!id && (id = findIdInText(bodyText))) idKind = 'text';
    var titleCandidateLens = [];
    if (doc) {
      var els = doc.querySelectorAll("[data-testid*='title' i],[class*='title' i],h1,h2,h3,h4,strong,a");
      for (var i = 0; i < els.length && i < 500 && titleCandidateLens.length < 6; i++) {
        var t = norm(els[i].textContent);
        if (t && looksLikeTitleText(t) && t !== st.text && titleCandidateLens.indexOf(t.length) === -1) {
          titleCandidateLens.push(t.length);
        }
      }
    }
    var cleanUrl = (opts.url || '').split('?')[0];
    var host = '';
    try { host = location.hostname; } catch (e) { /* 非页面环境 */ }

    // 进度条内容与“当前步骤”猜测：远程排查阶段卡住/跳步时必需（显示原始步骤）
    var stepsAll = snappProgress ? snappProgress.steps : collectProgressInfo(doc).items;
    var barCurrent = snappProgress ? snappProgress.label : stepsAll.length ? guessCurrentFromSteps(stepsAll) : '';

    var htmlCls = '';
    try { htmlCls = String(doc.documentElement.className || '').slice(0, 80); } catch (e) { /* 忽略 */ }
    return {
      url: cleanUrl.slice(0, 120),
      host: host,
      htmlClass: htmlCls,
      translated: isTranslatedPage(doc),
      menuPage: looksLikeMenuPage(doc),
      formOrConsent: looksLikeConsent(doc) || looksLikeWizard(doc) || looksLikeDraftEditor(doc),
      statusSource: st.source,
      status: st.text,
      progressSteps: stepsAll.map(function (it) { return it.text; }),
      barCurrent: barCurrent,
      idKind: idKind,
      idOk: !!id,
      titleLen: title ? title.length : 0,
      titleCandidateLens: titleCandidateLens,
      journal: findJournalInDOM(doc, title) || ''
    };
  }

  global.PTParse = {
    parseManuscriptsFromDocument: parseManuscriptsFromDocument,
    scanDocument: scanDocument,
    parseManuscriptsFromJSON: parseManuscriptsFromJSON,
    findJournalNameInJSON: findJournalNameInJSON,
    diagnoseCards: diagnoseCards,
    statusDay: statusDay,
    snappProgressSource: snappProgressSource,
    isAuthenticationUrl: isAuthenticationUrl,
    hasPageUiFields: hasPageUiFields,
    isLegacyPageRecord: isLegacyPageRecord,
    classifyHeader: classifyHeader
  };
})(typeof self !== 'undefined' ? self : this);
