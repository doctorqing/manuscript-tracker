/* options.js — 设置页逻辑 */
'use strict';

var DEFAULTS = {
  checkIntervalMin: 30, notify: true, deepRefresh: false, deepIntervalMin: 360,
  pushChannel: 'serverchan', serverChanSendKey: '', pushplusToken: '',
  wecomCorpId: '', wecomAgentId: '', wecomSecret: ''
};

function load() {
  chrome.storage.local.get(['settings', 'manuscripts']).then(function (data) {
    var s = Object.assign({}, DEFAULTS, data.settings || {});
    document.getElementById('interval').value = String(s.checkIntervalMin);
    document.getElementById('notify').checked = !!s.notify;
    document.getElementById('deepRefresh').checked = !!s.deepRefresh;
    document.getElementById('deepInterval').value = String(s.deepIntervalMin);
    var pushOn = !!(s.serverChanSendKey || s.pushplusToken || (s.wecomCorpId && s.wecomAgentId && s.wecomSecret));
    document.getElementById('pushEnabled').checked = pushOn;
    document.getElementById('pushChannel').value = s.pushChannel || 'serverchan';
    document.getElementById('serverChanKey').value = s.serverChanSendKey || '';
    document.getElementById('pushplusToken').value = s.pushplusToken || '';
    document.getElementById('wecomCorpId').value = s.wecomCorpId || '';
    document.getElementById('wecomAgentId').value = s.wecomAgentId || '';
    document.getElementById('wecomSecret').value = s.wecomSecret || '';
    syncPushBoxes();
    var n = Object.keys(data.manuscripts || {}).length;
    document.getElementById('stat').textContent = '当前已追踪 ' + n + ' 篇稿件';
  });
}

document.getElementById('save').addEventListener('click', function () {
  var settings = {
    checkIntervalMin: Number(document.getElementById('interval').value) || 30,
    notify: document.getElementById('notify').checked,
    deepRefresh: document.getElementById('deepRefresh').checked,
    deepIntervalMin: Number(document.getElementById('deepInterval').value) || 360,
    pushChannel: document.getElementById('pushChannel').value,
    serverChanSendKey: collectPushValue('serverChanKey').trim(),
    pushplusToken: collectPushValue('pushplusToken').trim(),
    wecomCorpId: collectPushValue('wecomCorpId').trim(),
    wecomAgentId: collectPushValue('wecomAgentId').trim(),
    wecomSecret: collectPushValue('wecomSecret').trim()
  };
  MTUI.request({ type: 'pt:saveSettings', settings: settings }).then(function () {
    var t = document.getElementById('saved');
    t.textContent = '已保存 ✓';
    t.classList.remove('hidden');
    setTimeout(function () { t.classList.add('hidden'); }, 1500);
  }).catch(function (error) {
    var t = document.getElementById('saved');
    t.textContent = '保存失败，' + error.message;
    t.classList.remove('hidden');
  });
});

document.getElementById('clear').addEventListener('click', function (e) {
  var btn = e.currentTarget;
  if (btn.dataset.armed === '1') {
    MTUI.request({ type: 'pt:clearAll' }).then(function () {
      btn.dataset.armed = '';
      btn.textContent = '清空全部数据';
      function collectPushValue(id) {
  return document.getElementById('pushEnabled').checked
    ? document.getElementById(id).value : '';
}

function syncPushBoxes() {
  var channel = document.getElementById('pushChannel').value;
  document.getElementById('serverchanBox').classList.toggle('hidden', channel !== 'serverchan');
  document.getElementById('pushplusBox').classList.toggle('hidden', channel !== 'pushplus');
  document.getElementById('wecomBox').classList.toggle('hidden', channel !== 'wecom');
}

document.getElementById('pushChannel').addEventListener('change', syncPushBoxes);
document.getElementById('pushEnabled').addEventListener('change', function () {
  if (!this.checked) {
    document.getElementById('serverChanKey').value = '';
    document.getElementById('pushplusToken').value = '';
    document.getElementById('wecomCorpId').value = '';
    document.getElementById('wecomAgentId').value = '';
    document.getElementById('wecomSecret').value = '';
  }
});
load();
    }).catch(function (error) {
      document.getElementById('stat').textContent = '清空失败，' + error.message;
    });
  } else {
    btn.dataset.armed = '1';
    btn.textContent = '再点一次确认清空';
    setTimeout(function () {
      if (btn.isConnected) {
        btn.dataset.armed = '';
        btn.textContent = '清空全部数据';
      }
    }, 3000);
  }
});

function collectPushValue(id) {
  return document.getElementById('pushEnabled').checked
    ? document.getElementById(id).value : '';
}

function syncPushBoxes() {
  var channel = document.getElementById('pushChannel').value;
  document.getElementById('serverchanBox').classList.toggle('hidden', channel !== 'serverchan');
  document.getElementById('pushplusBox').classList.toggle('hidden', channel !== 'pushplus');
  document.getElementById('wecomBox').classList.toggle('hidden', channel !== 'wecom');
}

document.getElementById('pushChannel').addEventListener('change', syncPushBoxes);
document.getElementById('pushEnabled').addEventListener('change', function () {
  if (!this.checked) {
    document.getElementById('serverChanKey').value = '';
    document.getElementById('pushplusToken').value = '';
    document.getElementById('wecomCorpId').value = '';
    document.getElementById('wecomAgentId').value = '';
    document.getElementById('wecomSecret').value = '';
  }
});
load();
