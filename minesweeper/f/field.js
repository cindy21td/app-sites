// Shortfield shared field page: /minesweeper/f/?c=<code>
// The app (1.1+) shares this link with a cleared field. It has no URL scheme or universal link, so the page shows
// the code to paste into "Play a code…" plus the App Store badge. No trackers, no network calls.
// The code is untrusted: it must pass the same checks as the app's BoardCode.field(from:)
// (swift/apps/minesweeper/Sources/Field/BoardCode.swift) before it is shown, and only ever through textContent.
(function () {
  'use strict';

  var GENERATOR_VERSION = 1; // Groundwork.version
  var FIELD_RE = /^SF(\d{1,3})-(\d{1,2})X(\d{1,2})X(\d{1,4})-([GC])([0-9A-Z]{1,13})-([0-9A-Z]{1,4})$/;
  var DAILY_RE = /^D-(\d{8})$/;
  var PRESETS = {
    '9x9x10': 'Beginner 9×9',
    '16x16x40': 'Intermediate 16×16',
    '30x16x99': 'Expert 30×16',
    '16x30x99': 'Expert 16×30',
  };
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function mineLimit(w, h) {
    return Math.max(1, Math.min(Math.floor(w * h * 0.3), w * h - 9));
  }

  // Base-36 value that must fit a UInt64, as Swift's UInt64(_:radix:) requires.
  function fitsUInt64(text) {
    var v = BigInt(0);
    for (var i = 0; i < text.length; i++) v = v * BigInt(36) + BigInt(parseInt(text[i], 36));
    return v <= BigInt('18446744073709551615');
  }

  /** { kind: 'field' | 'daily' | 'newer', code, what } or null. */
  function check(raw) {
    if (typeof raw !== 'string' || raw.length > 40) return null;
    var text = raw.trim().toUpperCase();
    var d = DAILY_RE.exec(text);
    if (d) {
      var n = Number(d[1]);
      if (n < 19000101 || n > 99991231) return null;
      var y = Math.floor(n / 10000),
        m = Math.floor(n / 100) % 100,
        day = n % 100;
      var when = m >= 1 && m <= 12 && day >= 1 && day <= 31 ? day + ' ' + MONTHS[m - 1] + ' ' + y : String(n);
      return {
        kind: 'daily',
        code: text,
        what: 'The daily field for ' + when + ': Intermediate 16×16, 40 mines, no guessing needed.',
      };
    }
    var f = FIELD_RE.exec(text);
    if (!f) return null;
    var version = Number(f[1]);
    if (version !== GENERATOR_VERSION) return version > GENERATOR_VERSION ? { kind: 'newer', code: text } : null;
    var w = Number(f[2]),
      h = Number(f[3]),
      mines = Number(f[4]);
    var key = w + 'x' + h + 'x' + mines;
    var preset = PRESETS[key];
    if (!preset && !(w >= 5 && w <= 40 && h >= 5 && h <= 40 && mines >= 1 && mines <= mineLimit(w, h))) return null;
    if (!fitsUInt64(f[6])) return null;
    if (parseInt(f[7], 36) >= w * h) return null;
    var size = preset ? preset + ', ' + mines + ' mines' : 'Custom ' + w + '×' + h + ', ' + mines + ' mines';
    var mode = f[5] === 'G' ? 'no guessing needed' : 'classic random, may need a guess';
    // The app writes the size separator and mode letter in lower case; show it as the app does.
    var shown = 'SF' + version + '-' + w + 'x' + h + 'x' + mines + '-' + f[5].toLowerCase() + f[6] + '-' + f[7];
    return { kind: 'field', code: shown, what: size + ', ' + mode + '.' };
  }

  function readParam() {
    try {
      return new URLSearchParams(window.location.search).get('c');
    } catch (e) {
      return null;
    }
  }

  function show(id, on) {
    var el = document.getElementById(id);
    if (el) el.hidden = !on;
  }

  function render() {
    var result = check(readParam());
    if (!result) {
      document.getElementById('title').textContent = 'Shortfield Minesweeper';
      show('lead', false);
      show('bad', true);
      return;
    }
    document.getElementById('code').textContent = result.code;
    show('code-wrap', true);
    if (result.kind === 'newer') {
      show('newer', true);
      return;
    }
    document.getElementById('what').textContent = result.what;
    if (navigator.clipboard && window.isSecureContext) {
      show('copy-wrap', true);
      var button = document.getElementById('copy');
      button.addEventListener('click', function () {
        navigator.clipboard.writeText(result.code).then(
          function () {
            button.textContent = 'Copied';
          },
          function () {},
        );
      });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render);
  else render();
})();
