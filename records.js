'use strict';

const MTRecords = (() => {
  const uuidPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

  function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function idKey(id) {
    return typeof id === 'string' ? id.trim().toLowerCase() : '';
  }

  function idsOf(record) {
    const prefix = record.journalSlug + '::id:';
    const keyId = record.key && record.key.startsWith(prefix) ? record.key.slice(prefix.length) : '';
    const aliases = Array.isArray(record.aliases) ? record.aliases : [];
    return [...new Set([record.id, keyId, ...aliases].map(idKey).filter(Boolean))];
  }

  function makeKey(slug, record) {
    const id = idKey(record.id);
    return slug + (id ? '::id:' + id : '::title:' + MTStages.statusKey(record.title));
  }

  function findMatch(records, candidate) {
    const ids = idsOf(candidate);
    const exact = ids.length ? records.filter(record => idsOf(record).some(id => ids.includes(id))) : [];
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) {
      const primary = exact.filter(record => idKey(record.id) && idKey(record.id) === idKey(candidate.id));
      return primary.length === 1 ? primary[0] : undefined;
    }
    const title = MTStages.statusKey(candidate.title);
    if (!title || title === '(未识别标题)') return;
    const byTitle = records.filter(record => MTStages.statusKey(record.title) === title);
    if (byTitle.length === 1 && (!ids.length || !idsOf(byTitle[0]).length)) return byTitle[0];
  }

  function findInMap(map, slug, candidate) {
    const direct = map[makeKey(slug, candidate)];
    if (direct && (idKey(candidate.id) || MTStages.statusKey(direct.title) === MTStages.statusKey(candidate.title))) {
      return direct;
    }
    return findMatch(Object.values(map).filter(record => record.journalSlug === slug), candidate);
  }

  function availableKey(map, slug, candidate, preferred) {
    if (typeof preferred === 'string' && preferred.startsWith(slug + '::') && !Object.hasOwn(map, preferred)) return preferred;
    const base = makeKey(slug, candidate);
    if (!Object.hasOwn(map, base)) return base;
    // A legacy title key could be the first 100 characters of another record's title.
    let suffix = 2;
    while (Object.hasOwn(map, base + '::' + suffix)) suffix++;
    return base + '::' + suffix;
  }

  function mergeIds(record, incoming) {
    let id = record.id || '';
    if (!id || (uuidPattern.test(id) && incoming.id && !uuidPattern.test(incoming.id))) {
      id = incoming.id || id;
    }
    const aliases = [...new Set([...idsOf(record), ...idsOf(incoming)])].filter(alias => alias !== idKey(id));
    return { id, aliases };
  }

  function tombstoneFor(record, at) {
    return {
      key: record.key,
      journalSlug: record.journalSlug,
      id: record.id || '',
      aliases: idsOf(record),
      title: record.title || '',
      at
    };
  }

  function findTombstone(dismissed, slug, candidate) {
    const key = makeKey(slug, candidate);
    const direct = dismissed[key];
    if (direct && (!isObject(direct) || idKey(candidate.id) ||
        MTStages.statusKey(direct.title) === MTStages.statusKey(candidate.title))) return key;
    // 旧版只存主键和删除时间。用已知别名匹配这种旧墓碑。
    const aliasKey = idsOf(candidate).map(id => slug + '::id:' + id).find(id => dismissed[id]);
    if (aliasKey) return aliasKey;
    const record = findMatch(Object.values(dismissed).filter(value => isObject(value) && value.journalSlug === slug), candidate);
    return record && record.key;
  }

  function validUrl(value) {
    if (typeof value !== 'string') return '';
    try {
      const url = new URL(value);
      return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : '';
    } catch (error) {
      return '';
    }
  }

  function validTime(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 8.64e15;
  }

  function validRecord(record, key) {
    const textFields = [
      'id', 'title', 'journal', 'statusUrl', 'apiUrl', 'dateSubmitted', 'statusDate',
      'lastError', 'note', 'stageOverride', 'stageOverrideStatus', 'stageAtKey', 'statusSource'
    ];
    const times = ['firstTrackedAt', 'lastCheckedAt', 'lastChangeAt', 'stageStartedAt'];
    return isObject(record) && typeof record.journalSlug === 'string' && !!record.journalSlug &&
      record.key === key && key.startsWith(record.journalSlug + '::') &&
      typeof record.status === 'string' && !!record.status.trim() &&
      textFields.every(field => record[field] === undefined || typeof record[field] === 'string') &&
      times.every(field => record[field] === undefined || validTime(record[field])) &&
      (record.hidden === undefined || typeof record.hidden === 'boolean') &&
      (record.aliases === undefined || (Array.isArray(record.aliases) && record.aliases.every(alias => !!idKey(alias)))) &&
      (record.history === undefined || (Array.isArray(record.history) && record.history.every(entry =>
        isObject(entry) && typeof entry.status === 'string' && validTime(entry.at))));
  }

  function readableMap(map) {
    if (!isObject(map)) return {};
    return Object.fromEntries(Object.entries(map).filter(([key, record]) => validRecord(record, key)));
  }

  return {
    isObject, idsOf, findMatch, findInMap, availableKey, mergeIds, tombstoneFor, findTombstone,
    validUrl, validTime, validRecord, readableMap
  };
})();
