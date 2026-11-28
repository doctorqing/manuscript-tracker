'use strict';

const MTRefresh = (() => {
  const offscreenPage = 'offscreen.html';
  const requestTimeout = 12000;
  const parallelChecks = 6;
  const inFlight = new Map();
  let creatingDocument;

  async function ensureOffscreen() {
    if (!creatingDocument) {
      creatingDocument = (async () => {
        const url = chrome.runtime.getURL(offscreenPage);
        // getContexts is unavailable in Chromium 111–115.
        const contexts = chrome.runtime.getContexts
          ? await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] })
          : (await clients.matchAll({ includeUncontrolled: true })).filter(client => client.url === url);
        if (!contexts.length) {
          await chrome.offscreen.createDocument({
            url: offscreenPage,
            reasons: ['DOM_PARSER'],
            justification: 'Parse manuscript status pages retrieved by scheduled and manual checks.'
          });
        }
      })().finally(() => { creatingDocument = null; });
    }
    await creatingDocument;
  }

  async function parseHtml(html, url) {
    await ensureOffscreen();
    const response = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'parseHtml', html, url });
    if (!response || !Array.isArray(response.manuscripts)) throw new Error('状态页解析失败');
    return response;
  }

  async function readSource(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeout);
    let response;
    let body;
    try {
      response = await fetch(url, { credentials: 'include', signal: controller.signal });
      if (response.status === 401 || response.status === 403) {
        return { error: '投稿站点未允许访问，请登录后重试' };
      }
      if (!response.ok) return { error: '投稿站点返回 HTTP ' + response.status };
      body = await response.text();
    } catch (error) {
      return { error: controller.signal.aborted ? '状态页请求超时，请稍后重试' : '无法访问状态页，请检查网络后重试' };
    } finally {
      clearTimeout(timer);
    }

    const finalUrl = response.url || url;
    if (PTParse.isAuthenticationUrl(finalUrl)) {
      return { error: '投稿站点要求登录，请登录后重试' };
    }
    const isJson = /json/i.test(response.headers.get('content-type') || '') || /^\s*[[{]/.test(body);
    try {
      if (isJson) return { manuscripts: PTParse.parseManuscriptsFromJSON(JSON.parse(body)) };
      const parsed = await parseHtml(body, finalUrl);
      if (parsed.blockedPage === 'authentication') return { error: '投稿站点要求登录，请登录后重试' };
      return { manuscripts: parsed.manuscripts };
    } catch (error) {
      return { error: '状态页解析失败，请打开投稿页查看或手动扫描' };
    }
  }

  function sourceFor(url, cache) {
    if (!cache.has(url)) {
      if (!inFlight.has(url)) {
        inFlight.set(url, readSource(url).finally(() => inFlight.delete(url)));
      }
      cache.set(url, inFlight.get(url));
    }
    return cache.get(url);
  }

  async function checkOne(record, cache) {
    const urls = [...new Set([record.apiUrl, record.statusUrl].map(MTRecords.validUrl).filter(Boolean))];
    if (!urls.length) return { record, error: '没有可用的状态页地址，请打开投稿页后手动扫描' };

    let lastError = '';
    let parsed = false;
    for (const url of urls) {
      const result = await sourceFor(url, cache);
      if (result.error) {
        lastError = result.error;
      } else {
        parsed = true;
        const match = MTRecords.findMatch(result.manuscripts, record);
        if (match) return { record, match };
      }
    }

    const spa = /atyponrex|springernature|biomedcentral|^mdpi$|frontiers/i.test(record.journalSlug);
    if (parsed) {
      lastError = spa
        ? '该动态页面未返回这篇稿件，请打开投稿页以更新状态'
        : '状态页未找到这篇稿件，请打开投稿页确认登录和稿件列表';
    }
    return { record, error: lastError };
  }

  async function check(records) {
    const cache = new Map();
    const results = [];
    for (let offset = 0; offset < records.length; offset += parallelChecks) {
      const batch = records.slice(offset, offset + parallelChecks);
      results.push(...await Promise.all(batch.map(record => checkOne(record, cache))));
    }
    return results;
  }

  return { check };
})();
