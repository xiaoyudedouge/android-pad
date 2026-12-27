/* 兜底：脚本炸了也要让人看见原因，而不是白屏 */
(function () {
  function show(title, detail) {
    if (document.getElementById('__fatal')) return;
    var box = document.createElement('div');
    box.id = '__fatal';
    box.style.cssText = 'position:fixed;left:24px;bottom:24px;right:24px;padding:18px 22px;border-radius:16px;' +
      'background:#2a1013;border:1px solid rgba(255,107,107,.35);color:#ffb4b4;font:12px/1.7 monospace;' +
      'white-space:pre-wrap;z-index:9999;max-height:46vh;overflow:auto';
    box.textContent = title + '\n' + detail;
    document.body.appendChild(box);
  }
  window.addEventListener('error', function (e) {
    show('界面出现脚本错误：', (e && e.message ? e.message : '未知错误') + '\n' + (e.filename || ''));
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    show('界面出现未处理异常：', (r && (r.stack || r.message)) || String(r));
  });
  setTimeout(function () {
    if (!window.__booted) show('界面没有正常启动。', '请把这条信息连同 Logs 目录里的日志一起反馈。');
  }, 8000);
})();
