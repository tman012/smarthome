(function () {
  var root = document.documentElement;
  // v2.9.220: the on-screen keyboard. Fully Kiosk on the Fire shrinks the window while it is up; every size is scaled from the
  // window height (--u), so the whole app shrank and jumped. While a text field has focus and only the height dropped, the app keeps
  // its full height (--app-h) and the keyboard simply covers the bottom.
  var lockH = 0, lockW = 0;
  function editable(el) { return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable); }
  function hold() {
    var w = window.innerWidth, h = window.innerHeight;
    var kb = lockH > 0 && Math.abs(w - lockW) < 2 && lockH - h > 80 && editable(document.activeElement);
    if (!kb) { lockH = h; lockW = w; }
    root.classList.toggle('kb', kb);
    root.style.setProperty('--app-h', lockH + 'px');
    return kb;
  }
  hold();
  window.addEventListener('resize', hold);
  document.addEventListener('focusout', function () { setTimeout(hold, 350); });
  function fit() {
    if (hold()) return; // the keyboard is up: keep the full-height layout as it was
    var standalone = window.navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
    root.classList.toggle('standalone', !!standalone);
    if (!standalone) return;
    var ih = window.innerHeight;
    var portrait = window.matchMedia ? matchMedia('(orientation: portrait)').matches : ih >= window.innerWidth;
    var sh = portrait ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
    var sw = portrait ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
    var gap = sh - ih;
    if (!(gap > 0 && gap <= 140)) gap = 0;
    if (Math.abs(window.innerWidth - sw) > 2) gap = 0;
    if (gap && root.classList.contains('sh-mobile') && window.navigator.standalone === true) { // the phone app under the phone's status bar: the window is all there is
      var p = document.createElement('div');
      p.style.cssText = 'position:fixed;top:0;visibility:hidden;pointer-events:none;height:env(safe-area-inset-top, 0px)';
      root.appendChild(p);
      if (!p.offsetHeight) gap = 0;
      root.removeChild(p);
    }
    root.style.setProperty('--sa-gap', gap + 'px');
    root.style.setProperty('--full-h', (ih + gap) + 'px');
  }
  fit();
  window.addEventListener('resize', fit);
  window.addEventListener('orientationchange', function () { setTimeout(fit, 250); });
  window.addEventListener('pageshow', fit);
})();
