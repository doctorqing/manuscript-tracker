const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

function startTracker({ fetch, initial = {} } = {}) {
  const state = structuredClone({ settings: { checkIntervalMin: 30, notify: false }, ...initial });
  const notifications = [];
  const event = { addListener() {} };
  const extensionUrl = 'chrome-extension://tracker/';
  let handleMessage;
  const chrome = {
    storage: {
      local: {
        async get(keys) {
          const items = typeof keys === 'string' ? [keys] : keys;
          return structuredClone(Object.fromEntries(items.map(key => [key, state[key]])));
        },
        async set(patch) { Object.assign(state, structuredClone(patch)); }
      },
      onChanged: event
    },
    action: { async setBadgeText() {}, async setBadgeBackgroundColor() {} },
    alarms: { onAlarm: event, async get() { return { periodInMinutes: 30 }; }, async create() {} },
    notifications: { create(options) { notifications.push(options); } },
    runtime: {
      getURL: value => extensionUrl + value,
      onMessage: { addListener(callback) { handleMessage = callback; } },
      onInstalled: event,
      onStartup: event
    }
  };
  const context = vm.createContext({ console, URL, AbortController, setTimeout, clearTimeout, fetch, chrome });
  context.self = context;
  context.importScripts = (...files) => {
    for (const filename of files) {
      vm.runInContext(readFileSync(path.join(__dirname, '..', filename), 'utf8'), context, { filename });
    }
  };
  context.importScripts('background.js');
  const send = message => new Promise(resolve => {
    handleMessage(message, { url: extensionUrl + 'dashboard.html' }, result => resolve(structuredClone(result)));
  });
  const evaluate = code => vm.runInContext(code, context);
  const track = (manuscripts, options = {}) => send({
    type: 'pt:track', manuscripts, journalSlug: 'example', ...options
  });
  return { state, track, send, evaluate, notifications };
}

const sample = (id, status = 'Submitted', extra = {}) => ({
  id, status, title: 'Example manuscript ' + id, ...extra
});
const key = id => 'example::id:' + id.toLowerCase();

test('account controls, pop-up warnings, and consent actions cannot create manuscript records', async () => {
  const tracker = startTracker();
  const bad = sample('CREATE_ACCOUNT_1', 'Reject All Confirm My Choices', {
    title: 'Please add this site to your pop-up blocker exception list'
  });
  const real = sample('JOURNAL-26-0001', 'Rejected');
  assert.equal((await tracker.track([bad, real], { force: true })).tracked, 1);
  assert.equal((await tracker.track([sample(real.id, 'Reject All Confirm My Choices')])).tracked, 0);
  assert.equal(tracker.state.manuscripts[key(real.id)].status, 'Rejected');
  const parsed = tracker.evaluate('PTParse.parseManuscriptsFromJSON(' + JSON.stringify([bad, real]) + ')');
  assert.deepEqual(Array.from(parsed, record => record.id), [real.id]);
  assert.equal(tracker.evaluate('PTParse.isAuthenticationUrl("https://journal.example/portal?ACTION=RESET+PASSWORD")'), true);
  assert.equal(tracker.evaluate('PTParse.isAuthenticationUrl("https://journal.example/portal?ACTION=AUTHOR")'), false);
});

test('startup and old backups archive only records with corroborating account-page clues', async () => {
  const bad = { ...sample('CREATE_ACCOUNT_1', 'Reject All Confirm My Choices'), journalSlug: 'example',
    key: key('CREATE_ACCOUNT_1'), note: 'Retain the original saved entry' };
  const real = { ...sample('JOURNAL-26-0001', 'Rejected'), journalSlug: 'example', key: key('JOURNAL-26-0001') };
  const manuscripts = { [bad.key]: bad, [real.key]: real };
  const tracker = startTracker({ initial: { manuscripts } });
  const { backup } = await tracker.send({ type: 'pt:export' });
  assert.deepEqual(backup.manuscripts, { [real.key]: real });
  assert.deepEqual(tracker.state.ignoredPageRecords[bad.key], bad);
  const result = await tracker.send({ type: 'pt:import', backup: { app: 'manuscript-tracker', manuscripts } });
  assert.deepEqual(result, { ok: true, added: 0, updated: 1, ignored: 1 });
  assert.deepEqual(Object.keys(tracker.state.manuscripts), [real.key]);
  assert.deepEqual(tracker.state.ignoredPageRecords[bad.key], bad);
});

test('reviewer actions are peer review; same-stage updates do not spam history; truncation caps at 50', async () => {
  const tracker = startTracker();
  const stage = text => tracker.evaluate('MTStages.stageKeyOf(' + JSON.stringify(text) + ')');
  assert.equal(stage('Reviewers accepted'), 'under-review');
  assert.equal(stage('Reviewer declined'), 'under-review');
  assert.equal(stage('Reviewer invitation rejected'), 'under-review');
  assert.equal(stage('Accepted'), 'accepted');
  assert.equal(stage('Rejected'), 'rejected');
  assert.equal(stage('In Production'), 'accepted');
  await tracker.track([sample('A-1', 'Under Review')]);
  const start = tracker.state.manuscripts[key('A-1')].stageStartedAt;
  // 同一阶段的不同表述（接口粗状态 vs 页面句子）不产生历史——防止两个数据源互相翻转刷历史
  for (let count = 1; count <= 51; count++) {
    await tracker.track([sample('A-1', 'Under Review (' + count + ')')]);
  }
  let rec = tracker.state.manuscripts[key('A-1')];
  assert.equal(rec.history.length, 1);
  assert.equal(rec.status, 'Under Review');
  assert.equal(rec.stageStartedAt, start);
  assert.equal(tracker.evaluate('MTStages.stageSince(' + JSON.stringify(rec) + ')'), start);
  // 真实阶段变化仍逐条记录，且历史封顶 50 条
  for (let round = 0; round < 60; round++) {
    await tracker.track([sample('A-1', round % 2 ? 'With Editor' : 'Under Review')]);
  }
  rec = tracker.state.manuscripts[key('A-1')];
  assert.equal(rec.history.length, 50);
  assert.equal(rec.status, 'With Editor'); // 60 轮交替，最后一轮为 With Editor
});

test('concurrent writes preserve both records and manual edits', async () => {
  const tracker = startTracker({ initial: { settings: { checkIntervalMin: 30, notify: true } } });
  await Promise.all([
    tracker.track([sample('A-1', 'Submitted', { statusDate: '2026-04-20' })]),
    tracker.track([sample('A-2')])
  ]);
  assert.equal(Object.keys(tracker.state.manuscripts).length, 2);
  await tracker.send({ type: 'pt:updateRecord', key: key('A-1'), stage: 'with-editor', status: 'Submitted' });
  await Promise.all([
    tracker.track([sample('A-1', 'Under Review')]),
    tracker.send({ type: 'pt:updateRecord', key: key('A-1'), note: 'Example note' })
  ]);
  const rec = tracker.state.manuscripts[key('A-1')];
  assert.equal(rec.status, 'Under Review');
  assert.equal(rec.statusDate, '');
  assert.equal(rec.stageOverride, undefined);
  assert.equal(rec.note, 'Example note');
  assert.match(tracker.notifications.at(-1).message, /Submitted → Under Review/);
});

test('distinct same-title IDs stay separate and confirmed aliases share a tombstone', async () => {
  const tracker = startTracker();
  const title = 'A legitimate shared title';
  await tracker.track([sample('A-1', 'Submitted', { title }), sample('A-2', 'Under Review', { title })]);
  assert.equal(Object.keys(tracker.state.manuscripts).length, 2);
  assert.equal(tracker.state.manuscripts[key('A-1')].status, 'Submitted');
  assert.equal(tracker.state.manuscripts[key('A-2')].status, 'Under Review');

  const internalId = '11111111-1111-4111-a111-111111111111';
  await tracker.track([sample(internalId, 'Submitted', { title: 'Alias sample' })]);
  const response = { manuscripts: [{ id: internalId, manuscriptNumber: 'A-3', title: 'Alias sample', status: 'Under Review' }] };
  const parsed = tracker.evaluate('PTParse.parseManuscriptsFromJSON(' + JSON.stringify(response) + ')');
  await tracker.track(parsed);
  assert.equal(tracker.state.manuscripts[key(internalId)].id, 'A-3');
  await tracker.send({ type: 'pt:delete', key: key(internalId) });
  assert.equal((await tracker.track([sample('A-3', 'Under Review', { title: 'Alias sample' })])).tracked, 0);
  assert.equal((await tracker.track([sample('A-3', 'Under Review', { title: 'Alias sample' })], { force: true })).tracked, 1);
  assert.equal(Object.keys(tracker.state.dismissed).length, 0);
  await tracker.track([sample(internalId, 'With Editor', { title: 'Alias sample' })]);
  assert.equal(Object.keys(tracker.state.manuscripts).length, 3);
  assert.equal(tracker.state.manuscripts[key(internalId)].id, 'A-3');
});

test('list page chips never override detail progress; journal self-heals from translation', async () => {
  const tracker = startTracker();
  const progressSource = tracker.evaluate('PTParse.snappProgressSource');
  // 1) 详情页采集：With editor（带 snapp progress 来源 + detailCapture）
  await tracker.track([{
    id: 'SN-9', title: 'Example manuscript SN-9', status: 'With editor',
    statusDate: '22 October 2026', statusSource: progressSource, detailCapture: true
  }]);
  const k = key('SN-9');
  assert.equal(tracker.state.manuscripts[k].status, 'With editor');
  assert.equal(tracker.state.manuscripts[k].detailCapture, true);

  // 2) 列表芯片（不同阶段）不得覆盖详情进度
  await tracker.track([{ id: 'SN-9', title: 'Example manuscript SN-9', status: 'Revision (2026-10-22)', listCapture: true }]);
  assert.equal(tracker.state.manuscripts[k].status, 'With editor', '列表芯片不覆盖详情页阶段');

  // 3) 同阶段列表芯片也不覆盖（保持详情页干净状态文本）
  await tracker.track([{ id: 'SN-9', title: 'Example manuscript SN-9', status: 'With editor (2026-10-22)', listCapture: true }]);
  assert.equal(tracker.state.manuscripts[k].status, 'With editor');

  // 4) 期刊名中文自愈
  await tracker.track([{
    id: 'SN-9', title: 'Example manuscript SN-9', status: 'With editor',
    journalFromPage: '当前肥胖报告', detailCapture: true
  }]);
  assert.equal(tracker.state.manuscripts[k].journal, '当前肥胖报告');
  await tracker.track([{
    id: 'SN-9', title: 'Example manuscript SN-9', status: 'With editor',
    journalFromPage: 'Current Obesity Reports', detailCapture: true
  }]);
  assert.equal(tracker.state.manuscripts[k].journal, 'Current Obesity Reports', '拉丁期刊名自愈中文');
});

test('wizard-era junk journal labels self-heal from page captures', async () => {
  const tracker = startTracker();
  // 旧记录：期刊名是向导页时代的污染值
  await tracker.track([{ id: 'DOM-26-5249-RA', title: 'One-hour post-load plasma glucose for identifying intermediate hyperglycaemia and type 2 diabetes: ready for prime time?', status: 'Revise (21-Nov-2026)', journalFromPage: 'Files Attached by Journal' }]);
  const k = key('DOM-26-5249-RA');
  assert.equal(tracker.state.manuscripts[k].journal, 'Files Attached by Journal');

  // 新采集带正确期刊名 → 自愈
  await tracker.track([{ id: 'DOM-26-5249-RA', status: 'Revise (21-Nov-2026)', journalFromPage: 'Diabetes, Obesity and Metabolism' }]);
  assert.equal(tracker.state.manuscripts[k].journal, 'Diabetes, Obesity and Metabolism');
});

test('Snapp progress survives old interface results and accepts a later dated return', async () => {
  const live = sample('SN-1', 'Submission is under technical check', { statusDate: '24 November 2026' });
  const url = 'https://submission.springernature.com/submission/example';
  const apiUrl = 'https://submission.springernature.com/example-api';
  let response = live;
  const tracker = startTracker({ fetch: async () => Response.json([response]) });
  const site = { journalSlug: 'springernature', url, apiUrl };
  await tracker.track([live], site);
  await tracker.track([sample('SN-1', 'Under Review', {
    statusSource: 'snapp-progress', title: '这是一篇用于回归测试的中文稿件标题', statusDate: '2026年11月24日'
  })], site);
  const key = 'springernature::id:sn-1';
  assert.equal(tracker.state.manuscripts[key].status, 'Under Review');
  assert.equal(tracker.state.manuscripts[key].statusDate, '2026-11-24');
  assert.equal(tracker.state.manuscripts[key].title, live.title);

  const old = await tracker.send({ type: 'pt:refreshOne', key });
  assert.equal(old.changed, 0);
  assert.equal(tracker.state.manuscripts[key].status, 'Under Review');
  await tracker.track([sample('SN-1', 'Peer review', { statusDate: '24 November 2026' })], site);
  assert.equal(tracker.state.manuscripts[key].history.length, 2);

  response = sample('SN-1', 'With Editor', { statusDate: '26 November 2026' });
  assert.equal((await tracker.send({ type: 'pt:refreshOne', key })).changed, 1);
  assert.equal(tracker.state.manuscripts[key].status, 'With Editor');
  assert.equal(tracker.state.manuscripts[key].statusSource, undefined);
});

test('refresh fetches each source once and preserves a deletion made while it is pending', async () => {
  const url = 'https://journal.example/submissions';
  let announceRequest;
  const requested = new Promise(resolve => { announceRequest = resolve; });
  let finishRequest;
  const response = new Promise(resolve => { finishRequest = resolve; });
  let requestCount = 0;
  const tracker = startTracker({
    fetch(actual) {
      assert.equal(actual, url);
      requestCount++;
      announceRequest();
      return response;
    }
  });
  await tracker.track([sample('A-1'), sample('A-2'), sample('A-3')], { apiUrl: url });
  const refresh = tracker.send({ type: 'pt:refreshAll' });
  await requested;
  await tracker.send({ type: 'pt:delete', key: key('A-1') });
  finishRequest(Response.json([sample('A-1', 'Under Review'), sample('A-2', 'With Editor')]));
  const result = await refresh;
  assert.equal(requestCount, 1);
  assert.deepEqual(result, { ok: true, checked: 1, failed: 1, skipped: 1, changed: 1, error: '' });
  assert.equal(tracker.state.manuscripts[key('A-1')], undefined);
  assert.equal(tracker.state.manuscripts[key('A-2')].status, 'With Editor');
  assert.match(tracker.state.manuscripts[key('A-3')].lastError, /未找到/);
});

test('backup round-trips metadata, accepts legacy records, and rejects corrupt records atomically', async () => {
  const tracker = startTracker();
  await tracker.track([sample('A-1'), sample('A-2')]);
  await tracker.send({ type: 'pt:updateRecord', key: key('A-1'), note: 'Example note', stage: 'with-editor',
    status: 'Submitted', applyRule: true });
  await tracker.send({ type: 'pt:saveSettings', settings: { checkIntervalMin: 120, notify: false } });
  await tracker.send({ type: 'pt:delete', key: key('A-2') });
  const { backup } = await tracker.send({ type: 'pt:export' });
  assert.equal(backup.schemaVersion, 2);

  const restored = startTracker();
  assert.equal((await restored.send({ type: 'pt:import', backup })).added, 1);
  assert.equal(restored.state.manuscripts[key('A-1')].note, 'Example note');
  assert.equal(restored.state.stageRules.submitted, 'with-editor');
  assert.equal(restored.state.settings.checkIntervalMin, 120);
  assert.equal((await restored.track([sample('A-2')])).tracked, 0);

  const legacy = { app: 'manuscript-tracker', manuscripts: backup.manuscripts };
  const reject = await restored.send({ type: 'pt:import', backup: {
    ...legacy, manuscripts: { ...legacy.manuscripts, invalid: null }
  } });
  assert.equal(reject.ok, false);
  assert.match(reject.error, /invalid/);
  assert.equal(Object.keys(restored.state.manuscripts).length, 1);
  assert.equal((await restored.send({ type: 'pt:import', backup: legacy })).updated, 1);
  assert.equal(restored.state.settings.checkIntervalMin, 120);
});
