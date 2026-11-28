'use strict';

chrome.runtime.onMessage.addListener(function (message, sender, respond) {
  if (!message || message.target !== 'offscreen' || message.type !== 'parseHtml' ||
      sender.id !== chrome.runtime.id || sender.tab) return;
  try {
    var document = new DOMParser().parseFromString(message.html, 'text/html');
    respond(PTParse.scanDocument(document, { url: message.url }));
  } catch (error) {
    respond({ error: error.message });
  }
});
