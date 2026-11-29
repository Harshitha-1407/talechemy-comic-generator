// Wire the uploaded Talechemy logo when present, while keeping the existing
// inline mark as a graceful fallback. No provider credentials are used here.
(function () {
  var logo = document.querySelector('[data-brand-logo] img');
  if (logo) {
    var reveal = function () {
      var holder = logo.closest('[data-brand-logo]');
      if (holder && logo.naturalWidth > 0) holder.classList.add('is-loaded');
    };
    if (logo.complete) reveal();
    logo.addEventListener('load', reveal);
    logo.addEventListener('error', function () {
      var holder = logo.closest('[data-brand-logo]');
      if (holder) holder.classList.remove('is-loaded');
    });

    var favicon = document.getElementById('site-favicon');
    if (favicon && logo.src) {
      var probe = new Image();
      probe.onload = function () {
        favicon.href = logo.src;
        favicon.type = 'image/png';
      };
      probe.src = logo.src;
    }
  }
})();
