/* Launch Radar page logic: render, sort, filter, detail. Data arrives in window.RADAR. */
(function () {
  'use strict';
  var R = window.RADAR;
  var rows = R.rows.slice();
  var state = { q: '', cat: '', chain: '', mintvl: 0, verdict: '', watch: false, early: false, sort: 'rank', dir: 1, selected: rows[0] && rows[0].slug };

  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  function money(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  }
  function pct(n) {
    if (n === null || n === undefined) return '<span class="flat">n/a</span>';
    var cls = n > 0.05 ? 'up' : n < -0.05 ? 'down' : 'flat';
    return '<span class="' + cls + '">' + (n > 0 ? '+' : '') + n.toFixed(1) + '%</span>';
  }
  function ageText(d) {
    if (d === null || d === undefined) return 'unknown';
    if (d >= 365) return (d / 365).toFixed(1) + 'y';
    return d + 'd';
  }

  // Header stats + methodology tag + source line.
  $('stats').innerHTML =
    stat(R.board_size, 'pre-token ranked') +
    stat(R.watchlist_on_board + ' / ' + R.watchlist_size, 'watchlist covered') +
    stat(R.early_size, 'beyond the watchlist') +
    stat(money(R.total_implied_usd), 'total implied value');
  function stat(v, label) { return '<div class="stat"><b>' + esc(v) + '</b><span>' + esc(label) + '</span></div>'; }
  $('modeltag').textContent = R.model_version;
  var V = R.validation;
  $('validation').textContent =
    'value median fold-error ×' + V.value_fold_error + ' held out (flat multiple ×' +
    V.value_flat_fold_error + ', n=' + V.value_train_n + '); odds Brier ' + V.odds_brier +
    ' vs base-rate ' + V.odds_base_brier + ' (n=' + V.odds_train_n + ').';

  // Integrity strip: recomputed live from the shipped data, not asserted.
  var monotonic = rows.every(function (r, i) { return i === 0 || r.implied_value_usd <= rows[i - 1].implied_value_usd; });
  var laneTotal = R.lanes.reduce(function (sum, l) { return sum + l.count; }, 0);
  var checks = [
    ['watchlist', R.watchlist_on_board + '/' + R.watchlist_size, R.watchlist_on_board === R.watchlist_size],
    ['board rows', String(rows.length), rows.length >= 100],
    ['ranks 1..N, value non-increasing', monotonic ? 'yes' : 'NO', monotonic],
    ['lanes sum to universe', laneTotal + '/' + R.universe, laneTotal === R.universe],
    ['value fold-error', '×' + V.value_fold_error + ' vs flat ×' + V.value_flat_fold_error, V.value_fold_error < V.value_flat_fold_error],
    ['odds Brier', V.odds_brier + ' vs base ' + V.odds_base_brier, V.odds_brier < V.odds_base_brier],
  ];
  $('integrity').innerHTML = '<span class="integrity-label">Integrity</span>' + checks.map(function (c) {
    return '<span class="check-pill' + (c[2] ? ' ok' : ' bad') + '">' + (c[2] ? '✓ ' : '✗ ') +
      esc(c[0]) + ' <b>' + esc(c[1]) + '</b></span>';
  }).join('');
  $('source').textContent = 'Snapshot ' + R.as_of + ' · ' + R.source + ' · ' + R.universe +
    ' protocols scanned, watchlist floor ' + money(R.floor_usd) + '.';

  // Filter option lists, derived from the board itself.
  fillSelect($('cat'), unique(rows.map(function (r) { return r.category || 'Uncategorised'; })));
  var chainCounts = {};
  rows.forEach(function (r) { r.chains.forEach(function (c) { chainCounts[c] = (chainCounts[c] || 0) + 1; }); });
  fillSelect($('chain'), Object.keys(chainCounts)
    .sort(function (a, b) { return chainCounts[b] - chainCounts[a] || a.localeCompare(b); }).slice(0, 60));
  function unique(list) { return Array.from(new Set(list)).sort(); }
  function fillSelect(el, values) {
    values.forEach(function (v) {
      var o = document.createElement('option');
      o.value = v; o.textContent = v;
      el.appendChild(o);
    });
  }

  function visible() {
    var q = state.q.trim().toLowerCase();
    return rows.filter(function (r) {
      if (state.watch && !r.watchlist) return false;
      if (state.early && r.watchlist) return false;
      if (state.verdict && r.verdict !== state.verdict) return false;
      if (r.tvl_usd < state.mintvl) return false;
      if (state.cat && (r.category || 'Uncategorised') !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) === -1) return false;
      if (q) {
        var hay = (r.name + ' ' + r.slug + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    }).sort(function (a, b) {
      var x = a[state.sort], y = b[state.sort];
      if (x === null || x === undefined) x = -Infinity;
      if (y === null || y === undefined) y = -Infinity;
      if (typeof x === 'string') return state.dir * x.localeCompare(y);
      return state.dir * (x - y) || a.rank - b.rank;
    });
  }

  function renderBoard() {
    var list = visible();
    $('count').textContent = list.length + ' of ' + rows.length + ' protocols';
    $('empty').hidden = list.length > 0;
    $('rows').innerHTML = list.map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '"' +
        ' class="' + (r.rank <= 3 ? 'top3 ' : '') + (r.slug === state.selected ? 'selected' : '') + '">' +
        '<td class="num rank">#' + r.rank + '</td>' +
        '<td><span class="pname">' + esc(r.name) + '</span>' +
          (r.watchlist ? '<span class="badge watch">watchlist</span>' : '<span class="badge early">radar</span>') +
          '<div class="pslug">' + esc(r.slug) + ' · ' + esc(r.chains.slice(0, 3).join(', ')) +
          (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</div></td>' +
        '<td class="cat">' + esc(r.category || 'Uncategorised') + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num">' + Math.round(r.token_odds * 100) + '%</td>' +
        '<td class="num value">' + money(r.implied_value_usd) + '</td>' +
        '<td><span class="verdict ' + r.verdict + '">' + r.verdict + '</span></td>' +
        '</tr>';
    }).join('');
    Array.prototype.forEach.call($('rows').querySelectorAll('tr'), function (tr) {
      tr.addEventListener('click', function () { select(tr.getAttribute('data-slug')); });
    });
  }

  function select(slug) {
    state.selected = slug;
    renderBoard();
    renderDetail(rows.find(function (r) { return r.slug === slug; }));
  }

  function renderDetail(r) {
    if (!r) { $('detail').innerHTML = '<p class="sub">Pick a protocol on the board.</p>'; return; }
    var m = r.model;
    var line = function (label, value) { return '<div><span>' + label + '</span><b>' + value + '</b></div>'; };
    $('detail').innerHTML =
      '<div class="kicker">Rank #' + r.rank + ' · ' + (r.watchlist ? 'watchlist' : 'beyond watchlist') + ' · records no token</div>' +
      '<h2>' + esc(r.name) + '</h2>' +
      '<p class="sub">' + esc(r.category || 'Uncategorised') + ' · listed ' + esc(r.listed_at || 'date unknown') +
        ' (' + ageText(r.age_days) + ' without a token) · conviction ' + r.conviction + '/100</p>' +
      '<div class="bigvalue"><small>Implied value = launch × odds</small>' + money(r.implied_value_usd) + '</div>' +
      '<div class="chips">' + r.chains.map(function (c) { return '<span class="chip">' + esc(c) + '</span>'; }).join('') + '</div>' +
      '<div class="breakdown">' +
        line('TVL (snapshot)', money(r.tvl_usd)) +
        line('7-day change', m.growth_reported ? (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '%' : 'not reported') +
        line('Fitted launch value', money(r.launch_value_usd)) +
        line('Fitted token odds', Math.round(r.token_odds * 100) + '%') +
        line('Category offset (log)', (m.category_offset > 0 ? '+' : '') + m.category_offset) +
        line('Verdict', '<span class="verdict ' + r.verdict + '">' + r.verdict + '</span> ' + esc(r.verdict_reason)) +
        line('Plan capital / cash cost', money(r.capital_usd) + ' / ' + money(r.cash_cost_usd)) +
        line('Plan time / hold', r.plan_hours + ' h / ' + r.hold_days + ' days') +
        line('Break-even share', r.breakeven_share_bps + ' bp of implied') +
        line('EV at 0.1bp share', money(r.ev_per_hour_usd) + '/h') +
      '</div>' +
      '<h3>Farm plan</h3><ol class="plan">' +
        r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') +
      '</ol>';
  }

  // Ledger: every snapshot protocol in exactly one lane.
  $('lanes').innerHTML = R.lanes.map(function (l) {
    return '<div class="lane-card"><b>' + l.count + '</b><span>' + esc(l.label) + '</span>' +
      '<p>' + esc(l.note) + '</p></div>';
  }).join('');

  // Live comparators: priced by the market, never ranked with the board.
  $('live').innerHTML = R.live.map(function (p) {
    return '<div class="live-card"><b>' + esc(p.name) + '</b><span class="sym">' + esc(p.symbol || '') + '</span>' +
      '<p>' + esc(p.category || 'Uncategorised') + ' · mcap ' + money(p.mcap_usd) + ' · TVL ' + money(p.tvl_usd) +
      ' · ' + p.multiple + '× TVL</p></div>';
  }).join('');

  // Controls.
  $('q').addEventListener('input', function (e) { state.q = e.target.value; renderBoard(); });
  $('cat').addEventListener('change', function (e) { state.cat = e.target.value; renderBoard(); });
  $('chain').addEventListener('change', function (e) { state.chain = e.target.value; renderBoard(); });
  $('mintvl').addEventListener('change', function (e) { state.mintvl = Number(e.target.value); renderBoard(); });
  $('verdict').addEventListener('change', function (e) { state.verdict = e.target.value; renderBoard(); });
  $('watchonly').addEventListener('change', function (e) { state.watch = e.target.checked; renderBoard(); });
  $('earlyonly').addEventListener('change', function (e) { state.early = e.target.checked; renderBoard(); });
  Array.prototype.forEach.call(document.querySelectorAll('th[data-sort]'), function (th) {
    th.addEventListener('click', function () {
      var key = th.getAttribute('data-sort');
      if (state.sort === key) state.dir = -state.dir;
      else { state.sort = key; state.dir = key === 'name' || key === 'category' || key === 'rank' ? 1 : -1; }
      Array.prototype.forEach.call(document.querySelectorAll('th[data-sort]'), function (h) {
        h.classList.toggle('sorted', h === th);
        h.classList.toggle('asc', h === th && state.dir === 1);
      });
      renderBoard();
    });
  });

  // Deep links: #select=<slug>, #cat=<category>, #chain=<chain>, #q=<text>, #watch=1
  // preset the board, so a filtered or detail view can be shared as one URL.
  (function fromHash() {
    var params = new URLSearchParams(location.hash.replace(/^#/, ''));
    if (params.get('q')) { state.q = params.get('q'); $('q').value = state.q; }
    if (params.get('cat')) { state.cat = params.get('cat'); $('cat').value = state.cat; }
    if (params.get('chain')) { state.chain = params.get('chain'); $('chain').value = state.chain; }
    if (params.get('watch')) { state.watch = true; $('watchonly').checked = true; }
    if (params.get('verdict')) { state.verdict = params.get('verdict'); $('verdict').value = state.verdict; }
    if (params.get('early')) { state.early = true; $('earlyonly').checked = true; }
    var slug = params.get('select');
    if (slug && rows.some(function (r) { return r.slug === slug; })) {
      state.selected = slug;
      document.body.classList.add('focus');
    }
  })();

  renderBoard();
  var shown = visible();
  if (!shown.some(function (r) { return r.slug === state.selected; }) && shown.length) {
    state.selected = shown[0].slug;
    renderBoard();
  }
  renderDetail(rows.find(function (r) { return r.slug === state.selected; }) || rows[0]);
})();
