/*
 * stages.js — 统一的阶段模型（内容脚本 / 后台 / 弹窗 / 数据面板共用）
 * 在所有加载 parse.js 的环境中必须先于 parse.js 加载。
 */
(function (global) {
  'use strict';

  // 进度轨道上展示的主线阶段（按推进顺序）
  var TRACK = [
    { key: 'submitted', en: 'Submitted', zh: '已投稿' },
    { key: 'technical-check', en: 'Technical Check', zh: '技术审查' },
    { key: 'with-editor', en: 'With Editor', zh: '编辑处理' },
    { key: 'under-review', en: 'Under Review', zh: '审稿中' },
    { key: 'decision', en: 'Decision', zh: '决定中' },
    { key: 'revision', en: 'Revision', zh: '修回' },
    { key: 'accepted', en: 'Accepted', zh: '录用' },
    { key: 'published', en: 'Published', zh: '已出版' }
  ];

  // 终局与其他
  var EXTRA = [
    { key: 'rejected', en: 'Rejected', zh: '拒稿' },
    { key: 'withdrawn', en: 'Withdrawn', zh: '撤稿' },
    { key: 'other', en: 'Other', zh: '其他' }
  ];

  var ALL = TRACK.concat(EXTRA);

  var ORDER = {
    submitted: 1, 'technical-check': 2, 'with-editor': 3, 'under-review': 4,
    decision: 5, revision: 6, accepted: 7, published: 8,
    rejected: 9, withdrawn: 9, other: 0
  };

  // “已通过某阶段”的里程碑（passed/cleared）→ 下一阶段的规范名
  var SUCCESSOR = {
    'submitted': 'technical-check',
    'technical-check': 'with-editor',
    'with-editor': 'under-review',
    'under-review': 'decision'
  };

  var CANONICAL = {};
  ALL.forEach(function (s) { CANONICAL[s.key] = s.en; });

  // 状态文本 → 阶段键。规则有序，先具体后一般：
  // “Your revised submission has passed our technical checks”判为技术审查而非修回
  var RULES = [
    ['under-review', /\breviewers?\s+(?:(?:has|have)\s+)?(?:accept\w*|declin\w*|reject\w*|withdr\w*)|\breviewer\s+invitations?\s+(?:accept\w*|declin\w*|reject\w*)|\b(?:accepted|declined|rejected)\s+by\s+(?:(?:a|the)\s+)?reviewers?\b/i],
    ['withdrawn', /withdraw/i],
    ['rejected', /reject|declin/i],
    ['published', /\bpublished\b|\bpublication\s+complete\b/i],
    ['accepted', /\baccept|\bin\s+production\b|\bproofs?\b/i],
    ['technical-check', /technical\s+check|quality\s+check|initial\s+validation|passed\s+(our\s+)?technical/i],
    ['under-review', /under\s+review|in\s+review|peer\s+review|consideration|reviewers?\s+(assigned|invited|completed|accepted|received)|required\s+reviews|awaiting\s+reviewer|sent\s+for\s+review/i],
    ['decision', /decision(?!\s+letter)/i],
    ['revision', /revis/i],
    ['with-editor', /with\s+(the\s+)?editor|editor\s+(assignment|assigned|invited)|editorial\s+assignment|awaiting\s+(editor|ae\b)|handling\s+editor/i],
    ['submitted', /submission\s+received|submitted|received\s+(your|the)\s+submission|received/i]
  ];

  function statusKey(text) {
    return String(text == null ? '' : text).replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function validStage(key) {
    return Object.prototype.hasOwnProperty.call(ORDER, key);
  }

  function stageKeyOf(text, userRules) {
    var t = statusKey(text);
    if (!t) return 'other';
    var override = userRules && Object.prototype.hasOwnProperty.call(userRules, t) && userRules[t];
    // 旧版保存规则时只转了小写，可能保留多余空格。
    var legacyKey = String(text).toLowerCase();
    if (!override && userRules && Object.prototype.hasOwnProperty.call(userRules, legacyKey)) override = userRules[legacyKey];
    if (override && validStage(override)) return override;
    for (var i = 0; i < RULES.length; i++) {
      if (RULES[i][1].test(t)) return RULES[i][0];
    }
    return 'other';
  }

  function stageForRecord(rec, rules) {
    if (validStage(rec.stageOverride) &&
        (!rec.stageOverrideStatus || statusKey(rec.stageOverrideStatus) === statusKey(rec.status))) {
      return rec.stageOverride;
    }
    return stageKeyOf(rec.status, rules);
  }

  function stageSince(rec, rules) {
    var current = stageForRecord(rec, rules);
    var currentStatus = statusKey(rec.status);
    var since = rec.lastChangeAt || rec.firstTrackedAt;
    var history = rec.history || [];
    for (var i = history.length - 1; i >= 0; i--) {
      var entry = history[i];
      var stage = statusKey(entry.status) === currentStatus ? current : stageKeyOf(entry.status, rules);
      if (stage !== current) return since;
      since = entry.at || since;
    }
    if (rec.stageAtKey === current && rec.stageStartedAt && (!since || rec.stageStartedAt < since)) return rec.stageStartedAt;
    return since;
  }

  function info(key) {
    for (var i = 0; i < ALL.length; i++) {
      if (ALL[i].key === key) return ALL[i];
    }
    return ALL[ALL.length - 1];
  }

  // 阶段在进度轨道上的位置；终局（拒稿/撤稿）与其他不在轨道上，返回 -1
  function trackIndex(key) {
    for (var i = 0; i < TRACK.length; i++) {
      if (TRACK[i].key === key) return i;
    }
    return -1;
  }

  global.MTStages = {
    TRACK: TRACK,
    EXTRA: EXTRA,
    ALL: ALL,
    ORDER: ORDER,
    SUCCESSOR: SUCCESSOR,
    CANONICAL: CANONICAL,
    statusKey: statusKey,
    validStage: validStage,
    stageKeyOf: stageKeyOf,
    stageForRecord: stageForRecord,
    stageSince: stageSince,
    info: info,
    trackIndex: trackIndex
  };
})(typeof self !== 'undefined' ? self : this);
