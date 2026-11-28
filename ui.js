'use strict';

const MTUI = (() => {
  async function request(message) {
    const response = await chrome.runtime.sendMessage(message);
    if (!response || !response.ok) throw new Error(response && response.error || '扩展后台没有响应');
    return response;
  }

  function refreshSummary(result, single) {
    if (single && result.failed) return '检查失败，' + result.error;
    if (!result.checked && !result.failed && !result.skipped) return '没有可检查的稿件';
    const parts = [];
    if (result.checked) parts.push((single ? '已检查' : '已检查 ' + result.checked + ' 篇'));
    if (result.changed) parts.push(result.changed + ' 篇状态更新');
    if (result.failed) parts.push(result.failed + ' 篇检查失败');
    if (result.skipped) parts.push(single ? '本次检查前后记录有更新，已保留最新记录' : result.skipped + ' 篇已更新或删除');
    return parts.join('，');
  }

  return { request, refreshSummary };
})();
