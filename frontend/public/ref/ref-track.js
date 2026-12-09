/* 自动生成（gen-ref.mjs）：参考站埋点。改这里，不要改 /ref/ref-track.js */
(function () {
  var script = document.currentScript;
  var PAGE = (script && script.getAttribute('data-page')) || 'unknown';
  var ENDPOINT = '/api/_track';
  var SOURCE = /FangcunAndroid/i.test(navigator.userAgent) ? 'android' : 'frontend';

  function send(event, props) {
    try {
      var body = JSON.stringify({ event: event, props: props || {}, source: SOURCE });
      if (navigator.sendBeacon) {
        try {
          if (navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'application/json' }))) return;
        } catch (e) { /* 退回到 fetch */ }
      }
      fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body,
        keepalive: true
      }).catch(function () {});
    } catch (e) { /* 埋点失败不影响页面 */ }
  }
  window.refTrack = send;

  function oncePerSession(key, fn) {
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, '1');
    } catch (e) { /* 无痕模式/禁用存储：照常记 */ }
    fn();
  }

  function pageOf(href) {
    var m = (href || '').match(/\/ref\/([a-z0-9-]+)(?:\.html)?/i);
    return m ? m[1] : '';
  }

  /* 访问：每个标签会话每页记一次，避免刷新与来回切换灌水 */
  oncePerSession('fc:ref_view:' + PAGE, function () {
    var from = document.referrer ? document.referrer.split('?')[0] : '';
    send('ref_view', { page: PAGE, internal: from.indexOf(location.origin) === 0 ? 1 : 0 });
  });

  document.addEventListener('click', function (e) {
    var link = e.target && e.target.closest ? e.target.closest('a') : null;
    if (!link) return;
    if (link.classList.contains('back') || link.classList.contains('brand')) {
      send('ref_back_to_app', { page: PAGE, via: link.classList.contains('back') ? 'back' : 'brand' });
      return;
    }
    if (link.classList.contains('write-btn') || link.classList.contains('cta')) {
      send('ref_back_to_app', { page: PAGE, via: link.classList.contains('write-btn') ? 'write' : 'cta' });
      return;
    }
    var section = (link.getAttribute('href') || '').match(/^#([a-z0-9-]+)$/i);
    if (section && link.closest('.toc')) {
      send('ref_tutorial_section', { section: section[1] });
      return;
    }
    var to = pageOf(link.getAttribute('href'));
    if (to && to !== PAGE) send('ref_nav', { from: PAGE, to: to });
  }, true);

  /* 词谱搜索：防抖 800ms，只记长度与命中数，不记原始词 */
  var searchTimer = null;
  document.addEventListener('input', function (e) {
    if (!e.target || e.target.id !== 'c-search') return;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () {
      var q = e.target.value.trim();
      if (!q) return;
      send('ref_cipai_search', {
        q_len: q.length,
        results: document.querySelectorAll('#c-list .item').length
      });
    }, 800);
  });

  /* 词谱展开：搜索列表（点词牌）与常用词牌 <details> */
  document.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('.cipai-list .item > button') : null;
    if (!btn) return;
    var detail = btn.parentNode ? btn.parentNode.querySelector('.detail') : null;
    if (detail && detail.style.display !== 'none') return;
    var nameEl = btn.querySelector('.cname');
    if (nameEl) send('ref_cipai_open', { cipai: nameEl.textContent });
  }, true);
  document.addEventListener('DOMContentLoaded', function () {
    Array.prototype.forEach.call(document.querySelectorAll('details.cat'), function (d) {
      d.addEventListener('toggle', function () {
        if (!d.open) return;
        var n = d.querySelector('.name');
        if (n) send('ref_cipai_open', { cipai: n.textContent });
      });
    });
  });
})();