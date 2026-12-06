'use strict';

const MTBackup = (() => {
  const app = 'manuscript-tracker';
  const schemaVersion = 2;
  const defaultSettings = { checkIntervalMin: 30, notify: true, deepRefresh: false, deepIntervalMin: 360, pushChannel: 'serverchan', serverChanSendKey: '', pushplusToken: '', wecomCorpId: '', wecomAgentId: '', wecomSecret: '' };
  const fields = ['manuscripts', 'dismissed', 'stageRules', 'settings'];

  function rulesOf(rules) {
    if (!MTRecords.isObject(rules)) return {};
    return Object.fromEntries(Object.entries(rules).flatMap(([status, stage]) => {
      const key = MTStages.statusKey(status);
      return key && MTStages.validStage(stage) ? [[key, stage]] : [];
    }));
  }

  function settingsOf(settings) {
    const interval = Number(settings && settings.checkIntervalMin);
    const deep = Number(settings && settings.deepIntervalMin);
    return {
      checkIntervalMin: Number.isFinite(interval) && interval > 0 ? Math.max(5, interval) : defaultSettings.checkIntervalMin,
      notify: typeof (settings && settings.notify) === 'boolean' ? settings.notify : defaultSettings.notify,
      deepRefresh: typeof (settings && settings.deepRefresh) === 'boolean' ? settings.deepRefresh : defaultSettings.deepRefresh,
      deepIntervalMin: Number.isFinite(deep) && deep > 0 ? Math.max(60, deep) : defaultSettings.deepIntervalMin,
      serverChanSendKey: typeof (settings && settings.serverChanSendKey) === 'string' ? settings.serverChanSendKey.trim() : '',
      pushChannel: typeof (settings && settings.pushChannel) === 'string' ? settings.pushChannel : 'serverchan',
      pushplusToken: typeof (settings && settings.pushplusToken) === 'string' ? settings.pushplusToken.trim() : '',
      wecomCorpId: typeof (settings && settings.wecomCorpId) === 'string' ? settings.wecomCorpId.trim() : '',
      wecomAgentId: typeof (settings && settings.wecomAgentId) === 'string' ? settings.wecomAgentId.trim() : '',
      wecomSecret: typeof (settings && settings.wecomSecret) === 'string' ? settings.wecomSecret.trim() : ''
    };
  }

  function create(data) {
    return {
      app,
      schemaVersion,
      exportedAt: new Date().toISOString(),
      manuscripts: MTRecords.readableMap(data.manuscripts),
      dismissed: data.dismissed || {},
      stageRules: rulesOf(data.stageRules),
      settings: settingsOf(data.settings)
    };
  }

  function parse(payload) {
    if (!MTRecords.isObject(payload)) throw new Error('备份应为 JSON 对象');
    const wrapped = Object.prototype.hasOwnProperty.call(payload, 'manuscripts');
    if (wrapped && payload.app !== undefined && payload.app !== app) throw new Error('备份来源无法识别');
    if (wrapped && payload.schemaVersion !== undefined && ![1, schemaVersion].includes(payload.schemaVersion)) {
      throw new Error('不支持这个备份版本');
    }
    const manuscripts = wrapped ? payload.manuscripts : payload;
    if (!MTRecords.isObject(manuscripts)) throw new Error('备份中的稿件列表格式无效');
    for (const [key, record] of Object.entries(manuscripts)) {
      if (!MTRecords.validRecord(record, key)) throw new Error('稿件记录格式无效（' + key + '）');
      for (const field of ['statusUrl', 'apiUrl']) {
        if (record[field] && !MTRecords.validUrl(record[field])) {
          throw new Error('稿件链接格式无效（' + key + '）');
        }
      }
    }

    const parsed = { manuscripts };
    if (!wrapped) return parsed;

    if (payload.dismissed !== undefined) {
      if (!MTRecords.isObject(payload.dismissed)) throw new Error('删除记录格式无效');
      for (const [key, entry] of Object.entries(payload.dismissed)) {
        if (!key.includes('::') || (!MTRecords.validTime(entry) && !validTombstone(entry, key))) {
          throw new Error('删除记录格式无效（' + key + '）');
        }
      }
      parsed.dismissed = payload.dismissed;
    }
    if (payload.stageRules !== undefined) {
      if (!MTRecords.isObject(payload.stageRules) || Object.entries(payload.stageRules).some(([key, stage]) =>
        !MTStages.statusKey(key) || !MTStages.validStage(stage))) throw new Error('阶段规则格式无效');
      parsed.stageRules = rulesOf(payload.stageRules);
    }
    if (payload.settings !== undefined) {
      if (!MTRecords.isObject(payload.settings) ||
          !Number.isFinite(payload.settings.checkIntervalMin) || payload.settings.checkIntervalMin < 5 ||
          typeof payload.settings.notify !== 'boolean') throw new Error('检查设置格式无效');
      parsed.settings = settingsOf(payload.settings);
    }
    return parsed;
  }

  function validTombstone(entry, key) {
    return MTRecords.isObject(entry) && MTRecords.validTime(entry.at) &&
      MTRecords.validRecord({ ...entry, status: 'Deleted' }, key);
  }

  return { fields, defaultSettings, rulesOf, settingsOf, create, parse };
})();
