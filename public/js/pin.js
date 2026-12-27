(function () {
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (t) { document.addEventListener(t, function (e) { e.preventDefault(); }, { passive: false }); });
  document.addEventListener('dblclick', function (e) { e.preventDefault(); }, { passive: false });
  var v = '', busy = false, lockedUntil = 0, lockTimer = null;
  var dots = [].slice.call(document.querySelectorAll('.dot')), dotsEl = document.getElementById('dots');
  var msg = document.getElementById('msg'), pad = document.getElementById('pad'), kbd = document.getElementById('kbd');
  function render() { dots.forEach(function (d, i) { d.classList.toggle('on', i < v.length); }); }
  function setMsg(t, err) { msg.textContent = t; msg.className = 'msg' + (err ? ' err' : ''); }
  function setDisabled(on) { [].forEach.call(pad.querySelectorAll('button'), function (b) { b.disabled = on; }); }
  function press(k) {
    if (busy || Date.now() < lockedUntil) return;
    if (k === 'del') v = v.slice(0, -1); else if (/^\d$/.test(k) && v.length < 4) v += k;
    render();
    if (v.length === 4) submit();
  }
  function fail(text) {
    setMsg(text, true);
    dotsEl.classList.remove('shake'); void dotsEl.offsetWidth; dotsEl.classList.add('shake');
    if (navigator.vibrate) navigator.vibrate(90);
    setTimeout(function () { v = ''; render(); busy = false; }, 420);
  }
  function lock(sec) {
    lockedUntil = Date.now() + sec * 1000; setDisabled(true);
    clearInterval(lockTimer);
    var tick = function () {
      var left = lockedUntil - Date.now();
      if (left <= 0) { clearInterval(lockTimer); setDisabled(false); setMsg(''); return; }
      var m = Math.ceil(left / 60000);
      setMsg('Too many attempts. Try again in ' + m + ' min.', true);
    };
    tick(); lockTimer = setInterval(tick, 15000);
  }
  function submit() {
    busy = true;
    fetch('/api/pin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: v }), credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { r: r, d: d }; }); })
      .then(function (x) {
        if (x.r.ok && x.d.ok) { document.body.classList.add('ok'); setMsg(''); setTimeout(function () { var n = ''; try { n = new URLSearchParams(location.search).get('next') || ''; } catch (e) { n = ''; } if (n !== '/settings' && n !== '/settings.html' && n !== '/mobile' && n !== '/mobile.html') n = '/'; location.replace(n); }, 120); return; }
        if (x.r.status === 429 && x.d.retryAfter) { fail(x.d.error || 'Too many attempts.'); lock(x.d.retryAfter); return; }
        var left = x.d.remaining;
        fail(left != null && left <= 2 ? 'Wrong PIN \u00b7 ' + left + (left === 1 ? ' try' : ' tries') + ' left' : (x.d.error || 'Wrong PIN'));
      })
      .catch(function () { fail("Can't reach the server"); });
  }
  pad.addEventListener('click', function (e) { var b = e.target.closest('button[data-k]'); if (b) press(b.getAttribute('data-k')); });
  document.addEventListener('keydown', function (e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (/^\d$/.test(e.key)) { e.preventDefault(); press(e.key); }
    else if (e.key === 'Backspace') { e.preventDefault(); press('del'); }
  });
  kbd.addEventListener('input', function () { var d = kbd.value.replace(/\D/g, ''); kbd.value = ''; for (var i = 0; i < d.length; i++) press(d[i]); });
  if (window.matchMedia && matchMedia('(pointer: fine)').matches) kbd.focus({ preventScroll: true });
})();
