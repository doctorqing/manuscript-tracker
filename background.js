/* Manuscript Tracker service worker. */
'use strict';
importScripts('stages.js', 'parse.js', 'records.js', 'backup.js', 'refresh.js');

const maxHistory = 50;
const passiveCheckInterval = 60 * 1000;
const cjk = /[一-鿿぀-ヿ가-힯]/;
const activeSingleChecks = new Map();
let writes = Promise.resolve();
let activeAllChecks;

async function readState() {
  const data = await chrome.storage.local.get(MTBackup.fields);
  return {
    manuscripts: MTRecords.readableMap(data.manuscripts),
    dismissed: MTRecords.isObject(data.dismissed) ? data.dismissed : {},
    stageRules: MTBackup.rulesOf(data.stageRules),
    settings: MTBackup.settingsOf(data.settings)
  };
}

function changeState(operation) {
  // Re-read after earlier writes commit. Network requests stay outside this queue.
  const task = writes.then(async () => operation(await readState()));
  writes = task.catch(() => {});
  return task;
}

async function commit(patch) {
  await chrome.storage.local.set(patch);
  if (patch.manuscripts) updateBadge(patch.manuscripts);
}

function updateBadge(map) {
  const count = Object.keys(map).length;
  void chrome.action.setBadgeText({ text: count ? String(count > 999 ? '999+' : count) : '' })
    .catch(() => {});
  void chrome.action.setBadgeBackgroundColor({ color: '#4f46e5' }).catch(() => {});
}

// ---- 微信推送渠道 ----
// 支持三选一（设置页选择，自动降级到已填写的渠道）：
// - serverchan：Server酱（sct.ftqq.com），免费额度 5 条/天，最简单
// - pushplus ：PushPlus（pushplus.plus），需实名认证，免费额度更高
// - wecom    ：企业微信自建应用消息，无条数限制（配合“微信插件”可在个人微信收到）
function resolvePushChannel(settings) {
  const wanted = settings.pushChannel;
  const has = {
    serverchan: !!settings.serverChanSendKey,
    pushplus: !!settings.pushplusToken,
    wecom: !!(settings.wecomCorpId && settings.wecomAgentId && settings.wecomSecret)
  };
  if (wanted && has[wanted]) return wanted;
  if (has.serverchan) return 'serverchan';
  if (has.pushplus) return 'pushplus';
  if (has.wecom) return 'wecom';
  return '';
}

const wecomTokenCache = { token: '', expiresAt: 0 };

async function wecomAccessToken(settings) {
  const now = Date.now();
  if (wecomTokenCache.token && now < wecomTokenCache.expiresAt) return wecomTokenCache.token;
  const url = 'https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=' +
    encodeURIComponent(settings.wecomCorpId) + '&corpsecret=' + encodeURIComponent(settings.wecomSecret);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  let data;
  try {
    const resp = await fetch(url, { signal: controller.signal });
    data = await resp.json();
  } finally {
    clearTimeout(timer);
  }
  if (!data || !data.access_token) {
    throw new Error('获取企业微信 token 失败：' + ((data && data.errmsg) || 'errcode ' + (data && data.errcode)));
  }
  wecomTokenCache.token = data.access_token;
  wecomTokenCache.expiresAt = Date.now() + (Math.max(60, (data.expires_in || 7200) - 300)) * 1000;
  return wecomTokenCache.token;
}

async function pushToWeChat(changes, settings) {
  const channel = resolvePushChannel(settings);
  if (!channel || !changes.length) return;
  const lines = changes.map(({ record, previous }) => {
    const name = record.journal + (record.id ? ' · ' + record.id : '');
    return previous
      ? '- **' + name + '**：' + previous + ' → ' + record.status
      : '- **' + name + '**：新稿件开始追踪（' + record.status + '）';
  });
  const title = (changes.length === 1
    ? '稿件更新：' + changes[0].record.status
    : '稿件更新 ×' + changes.length).slice(0, 32);
  const text = lines.join('\n') + '\n\n> 来自 Manuscript Tracker 浏览器插件';

  try {
    if (channel === 'serverchan') {
      const resp = await fetch('https://sctapi.ftqq.com/' + encodeURIComponent(settings.serverChanSendKey) + '.send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ title: title, desp: text }).toString()
      });
      const data = await resp.json().catch(() => null);
      if (data && data.code !== 0) console.warn('Server酱推送失败:', (data && data.message) || data);
    } else if (channel === 'pushplus') {
      const resp = await fetch('https://www.pushplus.plus/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: settings.pushplusToken, title: title, content: text, template: 'txt' })
      });
      const data = await resp.json().catch(() => null);
      if (data && data.code !== 200) console.warn('PushPlus 推送失败:', (data && data.msg) || data);
    } else if (channel === 'wecom') {
      let token = await wecomAccessToken(settings);
      let payload = {
        touser: '@all',
        msgtype: 'text',
        agentid: Number(settings.wecomAgentId) || 0,
        text: { content: (title + '\n' + text).slice(0, 600) }
      };
      let resp = await fetch('https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=' + encodeURIComponent(token), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      let data = await resp.json().catch(() => null);
      // token 过期（40014/42001）时刷新重试一次
      if (data && (data.errcode === 40014 || data.errcode === 42001)) {
        wecomTokenCache.token = '';
        token = await wecomAccessToken(settings);
        resp = await fetch('https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=' + encodeURIComponent(token), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        data = await resp.json().catch(() => null);
      }
      if (data && data.errcode !== 0) console.warn('企业微信推送失败:', (data && data.errmsg) || data);
    }
  } catch (error) {
    console.warn('微信推送失败（' + channel + '）', error);
  }
}

function publishChanges(changes, settings) {
  if (!settings.notify) return;
  for (const { record, previous } of changes) {
    const name = record.journal + (record.id ? ' · ' + record.id : '');
    const title = previous ? '稿件状态更新' : '新稿件开始追踪';
    const message = name + ' · ' + (previous ? previous + ' → ' : '') + record.status;
    try {
      chrome.notifications.create({ type: 'basic', iconUrl: 'icons/icon128.png', title, message },
        () => { void chrome.runtime.lastError; });
    } catch (error) {
      console.warn('Manuscript Tracker notification failed', error);
    }
  }
  // 微信推送（Server酱）：一轮检查的多个变化聚合成一条消息，节省免费额度
  if (settings.serverChanSendKey) {
    pushToWeChat(changes, settings).catch(error => console.warn('Server酱推送异常', error));
  }
}

function cleanFound(item) {
  if (!MTRecords.isObject(item) || typeof item.status !== 'string' || !item.status.trim()) return;
  const manuscript = { status: item.status.trim() };
  for (const field of ['id', 'title', 'dateSubmitted', 'statusDate', 'journalFromPage']) {
    manuscript[field] = typeof item[field] === 'string' ? item[field].trim() : '';
  }
  if (PTParse.hasPageUiFields(manuscript)) return;
  if (item.listCapture) manuscript.listCapture = true;
  if (item.detailCapture) manuscript.detailCapture = true;
  manuscript.aliases = MTRecords.idsOf({ aliases: item.aliases });
  if (item.statusSource === PTParse.snappProgressSource) manuscript.statusSource = item.statusSource;
  if (manuscript.id || manuscript.title) return manuscript;
}

function isSpuriousTitle(manuscript) {
  if (manuscript.id || !manuscript.title || manuscript.title.split(/\s+/).length > 6) return false;
  const titleWords = /\b(a|an|of|the|in|and|for|on|with|by|from|to|via|during|after|before|between|among|through|its|their|study|analysis|association|effect|effects|role)\b/i;
  return !titleWords.test(manuscript.title) && MTStages.stageKeyOf(manuscript.title) !== 'other';
}

function preferSnappProgress(current, found, currentStage, incomingStage) {
  if (current.statusSource !== PTParse.snappProgressSource || found.statusSource === current.statusSource) return false;
  if (incomingStage === 'other' || incomingStage === currentStage) return true;
  if (MTStages.ORDER[incomingStage] >= MTStages.ORDER[currentStage]) return false;
  // A dated later status can legitimately return to an earlier stage after a revision.
  const observed = PTParse.statusDay(current.statusDate);
  const incoming = PTParse.statusDay(found.statusDate);
  return !observed || !incoming || incoming <= observed;
}

function updateRecord(current, found, context, rules, now, changes) {
  const next = { ...current };
  const oldStatus = MTStages.statusKey(current.status);
  const incomingStatus = MTStages.statusKey(found.status);
  const currentStage = MTStages.stageKeyOf(current.status);
  const incomingStage = MTStages.stageKeyOf(found.status);
  const fromSnappProgress = found.statusSource === PTParse.snappProgressSource;
  const translated = /[A-Za-z]/.test(current.status) && !cjk.test(current.status) && cjk.test(found.status);
  // 列表页的状态芯片（如 Snapp 仪表盘的 “Revision (2026-10-22)”）是粗粒度汇总，
  // 会滞后于详情页：详情页已确认阶段时，列表的不同阶段不覆盖
  const listUpdate = !!found.listCapture && !found.detailCapture;
  const detailKnown = current.statusSource === PTParse.snappProgressSource || current.detailCapture;
  const preserveStatus = translated
    || (listUpdate && detailKnown && incomingStage !== MTStages.stageKeyOf(current.status))
    || preferSnappProgress(current, found, currentStage, incomingStage);
  if (!preserveStatus && oldStatus !== incomingStatus && !(fromSnappProgress && currentStage === incomingStage)) {
    next.status = found.status;
    next.statusDate = found.statusDate || '';
    next.lastChangeAt = now;
    next.history = [...(current.history || []), { status: found.status, at: now }].slice(-maxHistory);
    if (MTStages.statusKey(current.stageOverrideStatus || current.status) !== incomingStatus) {
      delete next.stageOverride;
      delete next.stageOverrideStatus;
    }
    next.stageAtKey = MTStages.stageForRecord(next, rules);
    next.stageStartedAt = MTStages.stageForRecord(current, rules) === next.stageAtKey
      ? MTStages.stageSince(current, rules) || now : now;
    delete next.statusSource;
    changes.push({ record: next, previous: current.status });
  } else if (!preserveStatus && found.statusDate) {
    next.statusDate = found.statusDate;
  }
  if (fromSnappProgress) {
    next.statusSource = found.statusSource;
    if (next.statusDate) next.statusDate = PTParse.statusDay(next.statusDate);
  }

  const ids = MTRecords.mergeIds(current, found);
  next.id = ids.id;
  if (JSON.stringify(current.aliases || []) !== JSON.stringify(ids.aliases)) next.aliases = ids.aliases;
  if (found.title && (!cjk.test(found.title) || cjk.test(current.title || '') || !/[A-Za-z]/.test(current.title || ''))) {
    next.title = found.title;
  }
  if (!current.dateSubmitted && found.dateSubmitted) next.dateSubmitted = found.dateSubmitted;
  if (context.url) next.statusUrl = context.url;
  if (context.apiUrl) next.apiUrl = context.apiUrl;
  const label = found.journalFromPage || context.label;
  const oldLabel = current.journal || '';
  const oldLabelJunk = /files\s+attached|error\s+close|reject\s+all|confirm\s+my\s+choices/i.test(oldLabel);
  if (label && label !== current.journalSlug &&
      (!oldLabel || oldLabel === current.journalSlug || /^(author|reviewer|editor)(\s|$)/i.test(oldLabel) || oldLabel.length < 4 ||
        (cjk.test(oldLabel) && /[A-Za-z]/.test(label)) || (oldLabelJunk && !/files\s+attached|error|close|ok/i.test(label)))) {
    next.journal = label;
  }
  if (current.lastError) next.lastError = '';
  const changed = Object.keys(next).some(field => next[field] !== current[field]);
  if (changed || !context.passive || now - (current.lastCheckedAt || 0) >= passiveCheckInterval) {
    next.lastCheckedAt = now;
    return next;
  }
  return current;
}

function applyFound(items, message) {
  if (!Array.isArray(items) || !items.length) return Promise.resolve({ changed: 0, tracked: 0 });
  const slug = typeof message.journalSlug === 'string' && message.journalSlug.trim() || 'unknown';
  const context = {
    url: MTRecords.validUrl(message.url),
    apiUrl: MTRecords.validUrl(message.apiUrl),
    label: typeof message.journalLabel === 'string' ? message.journalLabel : '',
    passive: message.force !== true
  };
  return changeState(async ({ manuscripts, dismissed, stageRules, settings }) => {
    const changes = [];
    const seen = new Set();
    const now = Date.now();
    let recordsChanged = false;
    let dismissedChanged = false;
    for (const item of items) {
      const found = cleanFound(item);
      if (!found) continue;
      const current = MTRecords.findInMap(manuscripts, slug, found);
      let tombstone = MTRecords.findTombstone(dismissed, slug, found);
      if (tombstone && context.passive) continue;
      const deleted = tombstone && MTRecords.isObject(dismissed[tombstone]) ? dismissed[tombstone] : {};
      const key = current ? current.key : MTRecords.availableKey(manuscripts, slug, found, deleted.key);
      if (seen.has(key)) continue;

      if (current) {
        const next = updateRecord(current, found, context, stageRules, now, changes);
        if (next !== current) {
          manuscripts[key] = next;
          recordsChanged = true;
        }
      } else {
        const englishSystem = /editorialmanager|manuscriptcentral|atyponrex|springernature|biomedcentral|frontiersin|mdpi\.com|nature\.com/i.test(context.url);
        if ((englishSystem && cjk.test(found.status)) || isSpuriousTitle(found)) continue;
        const record = {
          key,
          ...MTRecords.mergeIds(deleted, found),
          journalSlug: slug,
          journal: found.journalFromPage || context.label || slug,
          title: found.title || '(未识别标题)',
          status: found.status,
          statusSource: found.statusSource || '',
          listCapture: !!found.listCapture,
          detailCapture: !!found.detailCapture,
          statusUrl: context.url,
          apiUrl: context.apiUrl,
          dateSubmitted: found.dateSubmitted,
          statusDate: found.statusDate,
          firstTrackedAt: now,
          lastCheckedAt: now,
          lastChangeAt: now,
          stageAtKey: MTStages.stageKeyOf(found.status, stageRules),
          stageStartedAt: now,
          lastError: '',
          history: [{ status: found.status, at: now }]
        };
        manuscripts[key] = record;
        changes.push({ record });
        recordsChanged = true;
      }
      seen.add(key);
      while (tombstone) {
        delete dismissed[tombstone];
        dismissedChanged = true;
        tombstone = MTRecords.findTombstone(dismissed, slug, found);
      }
    }

    if (recordsChanged || dismissedChanged) {
      const patch = {};
      if (recordsChanged) patch.manuscripts = manuscripts;
      if (dismissedChanged) patch.dismissed = dismissed;
      await commit(patch);
      publishChanges(changes, settings);
    }
    return { changed: changes.length, tracked: seen.size };
  });
}

async function checkRecords(records) {
  const outcomes = await MTRefresh.check(records);
  return changeState(async ({ manuscripts, stageRules, settings }) => {
    const summary = { checked: 0, failed: 0, skipped: 0, changed: 0, error: '' };
    const changes = [];
    const now = Date.now();
    for (const { record, match, error } of outcomes) {
      const current = manuscripts[record.key];
      if (!current || ['firstTrackedAt', 'lastCheckedAt', 'lastChangeAt', 'status', 'statusSource', 'statusUrl', 'apiUrl']
        .some(field => current[field] !== record[field])) {
        summary.skipped++;
      } else if (match) {
        manuscripts[current.key] = updateRecord(current, match, {}, stageRules, now, changes);
        summary.checked++;
      } else {
        manuscripts[current.key] = { ...current, lastCheckedAt: now, lastError: error };
        summary.failed++;
        if (records.length === 1) summary.error = error;
      }
    }
    if (summary.checked || summary.failed) {
      await commit({ manuscripts });
      publishChanges(changes, settings);
    }
    summary.changed = changes.length;
    return summary;
  });
}

function refreshAll() {
  if (!activeAllChecks) {
    activeAllChecks = writes.then(readState).then(({ manuscripts }) => checkRecords(Object.values(manuscripts)))
      .finally(() => { activeAllChecks = null; });
  }
  return activeAllChecks;
}

function refreshOne(key) {
  if (!activeSingleChecks.has(key)) {
    const check = writes.then(readState).then(({ manuscripts }) => {
      if (!manuscripts[key]) throw new Error('该稿件已删除或不存在');
      return checkRecords([manuscripts[key]]);
    }).finally(() => activeSingleChecks.delete(key));
    activeSingleChecks.set(key, check);
  }
  return activeSingleChecks.get(key);
}

function editRecord(message) {
  return changeState(async ({ manuscripts, stageRules }) => {
    const record = manuscripts[message.key];
    if (!record) throw new Error('该稿件已删除或不存在');
    const next = { ...record };
    const patch = { manuscripts };
    if (typeof message.note === 'string') next.note = message.note;
    if (typeof message.hidden === 'boolean') next.hidden = message.hidden;
    if (message.stage !== undefined) {
      const statusKey = MTStages.statusKey(record.status);
      if (statusKey !== MTStages.statusKey(message.status)) throw new Error('稿件状态已更新，请重新选择阶段');
      if (message.stage === '') {
        delete next.stageOverride;
        delete next.stageOverrideStatus;
      } else {
        if (!MTStages.validStage(message.stage)) throw new Error('阶段无效');
        next.stageOverride = message.stage;
        next.stageOverrideStatus = statusKey;
        if (message.applyRule === true) patch.stageRules = { ...stageRules, [statusKey]: message.stage };
      }
    }
    manuscripts[record.key] = next;
    await commit(patch);
  });
}

function deleteRecord(key) {
  return changeState(async ({ manuscripts, dismissed }) => {
    const record = manuscripts[key];
    if (!record) throw new Error('该稿件已删除或不存在');
    delete manuscripts[key];
    dismissed[key] = MTRecords.tombstoneFor(record, Date.now());
    await commit({ manuscripts, dismissed });
  });
}

async function archivePageRecords(records) {
  const { ignoredPageRecords } = await chrome.storage.local.get('ignoredPageRecords');
  const archive = MTRecords.isObject(ignoredPageRecords) ? ignoredPageRecords : {};
  for (const record of records) {
    if (!Object.hasOwn(archive, record.key)) archive[record.key] = record;
  }
  return archive;
}

function removeLegacyPageRecords() {
  return changeState(async ({ manuscripts }) => {
    const ignored = Object.values(manuscripts).filter(PTParse.isLegacyPageRecord);
    if (!ignored.length) {
      updateBadge(manuscripts);
      return;
    }
    for (const record of ignored) delete manuscripts[record.key];
    await commit({ manuscripts, ignoredPageRecords: await archivePageRecords(ignored) });
  });
}

function importBackup(payload) {
  const incoming = MTBackup.parse(payload);
  return changeState(async state => {
    const { manuscripts } = state;
    const dismissed = { ...state.dismissed, ...incoming.dismissed };
    const ignored = [];
    let added = 0;
    let updated = 0;
    for (const record of Object.values(incoming.manuscripts)) {
      if (PTParse.isLegacyPageRecord(record)) {
        ignored.push(record);
        continue;
      }
      const current = MTRecords.findInMap(manuscripts, record.journalSlug, record);
      if (current) {
        const next = { ...current, ...record, ...MTRecords.mergeIds(record, current), key: current.key };
        if (MTStages.statusKey(current.status) !== MTStages.statusKey(record.status)) {
          if (!record.statusSource) delete next.statusSource;
          if (!record.stageOverride) {
            delete next.stageOverride;
            delete next.stageOverrideStatus;
          }
          if (!record.statusDate) next.statusDate = '';
        }
        manuscripts[current.key] = next;
        updated++;
      } else {
        const key = MTRecords.availableKey(manuscripts, record.journalSlug, record, record.key);
        manuscripts[key] = { ...record, key };
        added++;
      }
    }
    for (const record of Object.values(manuscripts)) {
      let tombstone;
      while ((tombstone = MTRecords.findTombstone(dismissed, record.journalSlug, record))) {
        delete dismissed[tombstone];
      }
    }
    const patch = { manuscripts, dismissed };
    if (ignored.length) patch.ignoredPageRecords = await archivePageRecords(ignored);
    if (incoming.stageRules) patch.stageRules = { ...state.stageRules, ...incoming.stageRules };
    if (incoming.settings) patch.settings = incoming.settings;
    await commit(patch);
    return { added, updated, ignored: ignored.length };
  });
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!message || message.target || typeof message.type !== 'string' || !message.type.startsWith('pt:')) return;
  (async () => {
    if (message.type === 'pt:track') return applyFound(message.manuscripts, message);
    const extensionUrl = chrome.runtime.getURL('');
    if (!sender.url || !sender.url.startsWith(extensionUrl)) throw new Error('此操作只能从扩展页面发起');

    switch (message.type) {
      case 'pt:refreshAll': return refreshAll();
      case 'pt:refreshOne': return refreshOne(message.key);
      case 'pt:updateRecord': return editRecord(message);
      case 'pt:delete': return deleteRecord(message.key);
      case 'pt:clearAll':
        return changeState(() => commit({ manuscripts: {}, dismissed: {}, ignoredPageRecords: {} }));
      case 'pt:export':
        await writes;
        return { backup: MTBackup.create(await readState()) };
      case 'pt:import':
        return importBackup(message.backup);
      case 'pt:saveSettings':
        return changeState(() => commit({ settings: MTBackup.settingsOf(message.settings) }));
      default: throw new Error('无法识别此操作');
    }
  })().then(result => respond({ ok: true, ...result }), error => respond({
    ok: false,
    error: (error && error.message) || String(error)
  }));
  return true;
});

// ---- 深度刷新：后台标签页方案 ----
// 动态页面（Snapp / Wiley REX / BMC / Frontiers / MDPI）的壳 HTML 没有数据，
// 普通 fetch 无法解析；与 GitHub 同类项目（IEEE-ScholarOne-Status-Monitor 的
// 持久浏览器方案）思路一致：用真实浏览器会话在后台标签页渲染页面，
// 让内容脚本完成识别后自动关闭。默认关闭，需在设置中开启。
const deepRefreshState = { running: false };

async function deepRefreshAll() {
  if (deepRefreshState.running) return;
  const { settings } = await chrome.storage.local.get('settings');
  const conf = MTBackup.settingsOf(settings);
  if (!conf.deepRefresh) return;
  const data = await chrome.storage.local.get('manuscripts');
  const map = MTRecords.readableMap(data.manuscripts);
  const spaRe = /atyponrex|springernature|biomedcentral|^mdpi$|frontiers/i;
  // 只挑动态系统、且轻量检查未覆盖（无 apiUrl）或上次检查异常的记录；
  // 每轮最多 5 个、去重状态页地址，避免刷屏
  const targets = Object.values(map)
    .filter(r => spaRe.test(r.journalSlug || '') && (r.lastError || !r.apiUrl))
    .sort((a, b) => (a.lastCheckedAt || 0) - (b.lastCheckedAt || 0));
  const seen = new Set();
  const queue = [];
  for (const r of targets) {
    const u = MTRecords.validUrl(r.statusUrl);
    if (u && !seen.has(u)) { seen.add(u); queue.push(u); }
    if (queue.length >= 5) break;
  }
  if (!queue.length) return;
  deepRefreshState.running = true;
  try {
    for (const url of queue) {
      let tab;
      try {
        tab = await chrome.tabs.create({ url: url, active: false });
        // 等待内容脚本完成首扫 + SPA 渲染（MutationObserver 会继续补扫）
        await new Promise(resolve => setTimeout(resolve, 20000));
      } catch (e) { /* 标签页可能被用户关闭 */ }
      try { if (tab && tab.id) await chrome.tabs.remove(tab.id); } catch (e) { /* 已关闭 */ }
    }
  } finally {
    deepRefreshState.running = false;
  }
}

async function ensureAlarm() {
  const { settings } = await chrome.storage.local.get('settings');
  const conf = MTBackup.settingsOf(settings);
  const period = conf.checkIntervalMin;
  const existing = await chrome.alarms.get('pt:check');
  if (!existing || existing.periodInMinutes !== period) {
    await chrome.alarms.create('pt:check', { periodInMinutes: period });
  }
  const deepPeriod = conf.deepRefresh ? conf.deepIntervalMin : 0;
  const deepExisting = await chrome.alarms.get('pt:deep-check');
  if (!deepPeriod) {
    if (deepExisting) await chrome.alarms.clear('pt:deep-check');
  } else if (!deepExisting || deepExisting.periodInMinutes !== deepPeriod) {
    await chrome.alarms.create('pt:deep-check', { periodInMinutes: deepPeriod });
  }
}

// ---- 更新/重载后自动把内容脚本注入已打开的投稿系统标签页 ----
// Chromium 的 ↻ 只重载扩展文件，不向已打开的页面重新注入内容脚本，
// 用户常因此以为“更新没生效”。这里在 onInstalled 时主动补注入，
// 注入是幂等的（重复扫描只是多跑几次相同解析，结果一致）。
function isSupportedSubmissionUrl(u) {
  try {
    var h = new URL(u).hostname;
    return (
      /editorialmanager\.com$/i.test(h) ||
      /manuscriptcentral\.com$/i.test(h) ||
      /atyponrex\.com$/i.test(h) ||
      /(^|\.)(snapp|submission)[a-z0-9.-]*\.springernature\.com$/i.test(h) ||
      /^submission\.biomedcentral\.com$/i.test(h) ||
      /^susy\.mdpi\.com$/i.test(h) ||
      /(^|\.)frontiersin\.org$/i.test(h) ||
      /^mts-[a-z0-9-]+\.(nature|springernature)\.com$/i.test(h)
    );
  } catch (e) {
    return false;
  }
}

function injectIntoTab(tab) {
  var u = tab.url || '';
  var isSpa = /atyponrex|springernature|biomedcentral|susy\.mdpi|frontiersin/i.test(u);
  var files = ['stages.js', 'parse.js', 'report.js'];
  if (isSpa) files.push('spa-bridge.js');
  files.push('detector.js');
  var p = chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: files });
  if (isSpa) {
    p = p.then(function () {
      return chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        files: ['spa-hook.js'],
        world: 'MAIN'
      });
    }).catch(function () { /* 页面不允许注入（如商店页），忽略 */ });
  }
  return p.catch(function () { /* 页面已关闭或不允许注入 */ });
}

function reinjectOpenTabs() {
  return chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] }).then(function (tabs) {
    var list = tabs.filter(function (t) { return t.id && isSupportedSubmissionUrl(t.url); });
    var i = 0;
    function next() {
      if (i >= list.length) return;
      return injectIntoTab(list[i++]).then(next);
    }
    return next();
  }).catch(function () { /* 无 tabs 权限等，忽略 */ });
}

chrome.runtime.onInstalled.addListener(function () {
  ensureAlarm().catch(console.warn);
  reinjectOpenTabs();
});
chrome.runtime.onStartup.addListener(function () { ensureAlarm().catch(console.warn); });
chrome.alarms.onAlarm.addListener(function (a) {
  if (a.name === 'pt:check') refreshAll().catch(console.warn);
  if (a.name === 'pt:deep-check') deepRefreshAll().catch(console.warn);
});
chrome.storage.onChanged.addListener(function (changes, area) {
  if (area === 'local' && changes.settings) ensureAlarm().catch(console.warn);
});

// Service Worker 唤醒时先归档旧版误识别记录，再同步角标。
removeLegacyPageRecords().catch(console.warn);
ensureAlarm().catch(function () {});
