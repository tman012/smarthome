(function () {
  var root = document.documentElement;
  function fit() {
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
    root.style.setProperty('--sa-gap', gap + 'px');
    root.style.setProperty('--full-h', (ih + gap) + 'px');
  }
  fit();
  window.addEventListener('resize', fit);
  window.addEventListener('orientationchange', function () { setTimeout(fit, 250); });
  window.addEventListener('pageshow', fit);
})();
