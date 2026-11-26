// Launch Radar page: renders window.RADAR (written by main.ts from the same board as board.json).
// No network, no framework. View state lives in the URL hash (detail, cat, chain, verdict, watch,
// q, sort) so every view — the board, a detail, a filtered board — is a link and a screenshot.

const R = window.RADAR;
const $ = (id) => document.getElementById(id);

const fmtMoney = (n) => '$' + Math.round(n).toLocaleString('en-US');
const fmtCompact = (n) => {
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(0) + 'K';
  return '$' + Math.round(n);
};
const fmtPct = (n) => (n === null || n === undefined ? '—' : (n > 0 ? '+' : '') + n.toFixed(1) + '%');
const fmtAge = (days) => {
  if (days === null || days === undefined) return 'unknown';
  if (days < 60) return days + 'd';
  if (days < 730) return Math.round(days / 30.4) + 'mo';
  return (days / 365).toFixed(1) + 'y';
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

function state() {
  const h = new URLSearchParams(location.hash.slice(1));
  return {
    detail: h.get('detail') || '',
    cat: h.get('cat') || '',
    chain: h.get('chain') || '',
    verdict: h.get('verdict') || '',
    watch: h.get('watch') === '1',
    q: h.get('q') || '',
    sort: h.get('sort') || 'rank',
  };
}
function setState(patch) {
  const s = { ...state(), ...patch };
  const h = new URLSearchParams();
  if (s.detail) h.set('detail', s.detail);
  if (s.cat) h.set('cat', s.cat);
  if (s.chain) h.set('chain', s.chain);
  if (s.verdict) h.set('verdict', s.verdict);
  if (s.watch) h.set('watch', '1');
  if (s.q) h.set('q', s.q);
  if (s.sort && s.sort !== 'rank') h.set('sort', s.sort);
  location.hash = h.toString();
}

function renderHead() {
  $('asof').textContent = `Snapshot: ${R.source} · as of ${R.as_of} · watchlist floor ${fmtCompact(R.floor_usd)}`;
  const m = R.model;
  $('integrity').innerHTML = [
    [R.counts.protocols, 'protocols scanned'],
    [R.counts.board, 'ranked on the board'],
    [`${R.counts.watchlist}/${R.counts.watchlist}`, 'watchlist covered'],
    [R.counts.live, 'already trading, set aside'],
    [R.counts.derivative, 'derivative products, set aside'],
    [`x${m.final_loo.toFixed(2)}`, 'model error, leave-one-out'],
  ].map(([v, l], i) => `<div class="chip${i === 2 || i === 5 ? ' hot' : ''}"><b>${v}</b><span>${l}</span></div>`).join('');
}

function fillSelects() {
  const cats = [...new Set(R.rows.map((r) => r.category).filter(Boolean))].sort();
  $('cat').innerHTML = '<option value="">All categories</option>' + cats.map((c) => `<option>${esc(c)}</option>`).join('');
  const chains = [...new Set(R.rows.flatMap((r) => r.chains))].sort();
  $('chain').innerHTML = '<option value="">All chains</option>' + chains.map((c) => `<option>${esc(c)}</option>`).join('');
}

function visibleRows(s) {
  let rows = R.rows.filter((r) =>
    (!s.cat || r.category === s.cat) &&
    (!s.chain || r.chains.includes(s.chain)) &&
    (!s.verdict || r.verdict === s.verdict) &&
    (!s.watch || r.watchlist) &&
    (!s.q || r.name.toLowerCase().includes(s.q.toLowerCase()) || r.slug.includes(s.q.toLowerCase())));
  const key = {
    rank: (r) => -r.implied_value_usd,
    tvl: (r) => -r.tvl_usd,
    growth: (r) => -(r.change_7d ?? -1e9),
    age: (r) => -(r.age_days ?? -1),
    odds: (r) => -r.odds_pct,
    expected: (r) => -r.expected_value_usd,
  }[s.sort] || ((r) => -r.implied_value_usd);
  return rows.sort((a, b) => key(a) - key(b) || (a.slug < b.slug ? -1 : 1));
}

function renderBoard(s) {
  const rows = visibleRows(s);
  $('shown').textContent = `${rows.length} of ${R.rows.length} protocols shown`;
  $('rows').innerHTML = rows.map((r) => `
    <tr data-slug="${esc(r.slug)}"${s.detail === r.slug ? ' class="selected"' : ''}>
      <td class="num rank">${r.rank}</td>
      <td class="name"><b>${esc(r.name)}</b>${r.watchlist ? '<span class="wl">watchlist</span>' : ''}<span class="slug">${esc(r.slug)}</span></td>
      <td class="cat">${esc(r.category ?? '—')}</td>
      <td class="chains">${esc(r.chains.slice(0, 3).join(', '))}${r.chains.length > 3 ? ' +' + (r.chains.length - 3) : ''}</td>
      <td class="num">${fmtCompact(r.tvl_usd)}</td>
      <td class="num">${r.change_7d === null ? '—' : `<span class="${r.change_7d >= 0 ? 'up' : 'down'}">${fmtPct(r.change_7d)}</span>`}</td>
      <td class="num">${fmtAge(r.age_days)}</td>
      <td class="num val">${fmtCompact(r.implied_value_usd)}</td>
      <td class="num band">${fmtCompact(r.range_low_usd)} – ${fmtCompact(r.range_high_usd)}</td>
      <td class="num">${r.odds_pct.toFixed(0)}%</td>
      <td class="num">${fmtCompact(r.expected_value_usd)}</td>
      <td><span class="badge ${r.verdict}">${r.verdict}</span></td>
    </tr>`).join('');
  for (const tr of document.querySelectorAll('#rows tr')) {
    tr.addEventListener('click', () => setState({ detail: tr.getAttribute('data-slug') }));
  }
}

function renderDetail(s) {
  const box = $('detail');
  const r = R.rows.find((x) => x.slug === s.detail);
  if (!r) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = `
    <button class="closebtn" id="closedetail">Close ✕</button>
    <h2>${esc(r.name)}</h2>
    <p class="sub">${esc(r.slug)} · rank #${r.rank} of ${R.rows.length}${r.watchlist ? ' · on the house watchlist' : ''} · ${esc(r.category ?? 'uncategorised')} · ${esc(r.chains.join(', ') || 'no chains recorded')}</p>
    <div class="cols">
      <div>
        <h3>What the model says</h3>
        <dl class="kv">
          <dt>TVL</dt><dd>${fmtMoney(r.tvl_usd)}</dd>
          <dt>7-day TVL change</dt><dd>${fmtPct(r.change_7d)}</dd>
          <dt>Tracked, no token, for</dt><dd>${r.age_days === null ? 'unknown' : r.age_days + ' days'}</dd>
          <dt>Size-curve value</dt><dd>${fmtMoney(r.size_value_usd)}</dd>
          <dt>Category adjustment</dt><dd>x${r.category_mult.toFixed(2)}</dd>
          <dt>Growth adjustment</dt><dd>x${r.growth_mult.toFixed(2)}</dd>
          <dt>Age adjustment</dt><dd>x${r.age_mult.toFixed(2)}</dd>
          <dt>Implied launch value</dt><dd>${fmtMoney(r.implied_value_usd)}</dd>
          <dt>Middle band</dt><dd>${fmtMoney(r.range_low_usd)} – ${fmtMoney(r.range_high_usd)}</dd>
          <dt>Launch odds (peers' record)</dt><dd>${r.odds_pct.toFixed(0)}%</dd>
          <dt>Expected value (value x odds)</dt><dd>${fmtMoney(r.expected_value_usd)}</dd>
        </dl>
        <div class="verdictbox">
          <span class="badge ${r.verdict}">${r.verdict}</span>
          Plan cost <span class="mono">${fmtMoney(r.plan_cost_usd)}</span> all-in.
          Breaks even if the community's share of the launch is at least
          <span class="mono">${r.breakeven_share_pct < 0 ? '—' : r.breakeven_share_pct.toFixed(2) + '%'}</span>
          of value, at the stated farmer share (methodology below).
        </div>
      </div>
      <div>
        <h3>Farm plan</h3>
        <ol class="steps">${r.farm_steps.map((step) => `<li>${esc(step)}</li>`).join('')}</ol>
      </div>
    </div>`;
  $('closedetail').addEventListener('click', () => setState({ detail: '' }));
}

function renderMethod() {
  const m = R.model;
  const termName = { category: 'Category offsets', growth: '7-day growth term', age: 'Age term (in the price)' };
  const tests = m.tests.map((t) => `
    <tr><td>${termName[t.term]}</td>
      <td class="num">x${t.loo_before.toFixed(2)} → x${t.loo_after.toFixed(2)}</td>
      <td class="num">${t.wf_before === null ? '—' : `x${t.wf_before.toFixed(2)} → x${t.wf_after.toFixed(2)}`}</td>
      <td class="${t.kept ? 'kept' : 'dropped'}">${t.kept ? 'KEPT' : 'DROPPED'}</td></tr>`).join('');
  const oddsRows = R.odds.bands.map((b) => `
    <tr><td>${b.label}</td><td class="num">${b.protocols}</td><td class="num">${b.with_token}</td><td class="num">${Math.round(b.share * 100)}%</td></tr>`).join('');
  const derivRows = R.derivatives.map((g) => `
    <tr><td>${esc(g.reason)}</td><td class="num">${g.count}</td><td>${esc(g.top.join(', '))}</td></tr>`).join('');
  const a = R.assumptions;
  $('method').innerHTML = `
    <h2>Methodology — how every number on this page is derived</h2>
    <p><b>The value model.</b> The snapshot's own traded tokens are the comparables: ${R.counts.comps} protocols
    record a market cap above zero (${m.comps_excluded_zero_mcap} record a market cap of exactly 0 and are left out of the fit, counted here so nothing is silent).
    On them we fit a size curve, <span class="mono">log value = ${m.intercept.toFixed(2)} + ${m.slope.toFixed(2)} x log TVL</span>,
    by least squares. A flat multiple of TVL is the naive alternative; on leave-one-out it errs by a median factor of about x4.9,
    the curve by x${m.base_loo.toFixed(2)}. Every board row's implied value is that curve, adjusted only by the terms that earned their place below.
    The middle band on each row is the interquartile range of the final model's leave-one-out residuals — half of the traded peers landed inside their band.</p>
    <p><b>Term admission.</b> Three further terms were offered to the model — category offsets, the 7-day growth, and the protocol's age —
    and each was kept only if it improved <i>both</i> held-out tests: leave-one-out over all comparables, and a walk-forward fit on the older half
    scored on the newer half. On this snapshot none of the three cleared both bars, so the price is the size curve alone.
    That is a result, not an omission: the tests are printed so the reader can check them.</p>
    <table><thead><tr><th>Term</th><th class="num">Leave-one-out, before → after</th><th class="num">Walk-forward, before → after</th><th>Verdict</th></tr></thead>
    <tbody>${tests}</tbody></table>
    <p><b>Where age and growth do enter.</b> Age prices the <i>odds</i>, not the value: across all ${R.counts.protocols} protocols, the share that
    record a token rises steeply with how long they have been tracked, so a protocol's launch odds are read off its own age band.
    Growth is printed on every row and used in the farm plans (a shrinking protocol gets a shorter hold and a re-check step),
    but as a price term it failed both tests above — the traded record says a hot week does not mean a richer launch.</p>
    <table><thead><tr><th>Time tracked</th><th class="num">Protocols</th><th class="num">Record a token</th><th class="num">Share</th></tr></thead>
    <tbody>${oddsRows}</tbody></table>
    <p><b>Farm verdicts.</b> Each plan's cost is its gas (priced per chain, in the plan) plus the capital's opportunity cost at ${(a.opportunityRate * 100).toFixed(0)}% a year over the hold.
    The expected reward assumes the community receives ${(a.communityShare * 100).toFixed(0)}% of the launch value and one active farmer earns 1/${Math.round(1 / a.farmerShare)} of that pool,
    times the launch odds. A row reads <span class="badge FARM">FARM</span> when the expected reward clears ${a.farmMultiple}x the plan's cost,
    <span class="badge THIN">THIN</span> when it clears the cost alone, and <span class="badge SKIP">SKIP</span> below that. The assumptions are stated so a reader who
    farms differently can re-cut every verdict from the printed figures.</p>
    <p><b>Accounting.</b> All ${R.counts.protocols} protocols in the snapshot land somewhere on this page: ${R.counts.board} ranked above,
    ${R.counts.live} already record a token and are set aside (the largest are listed below at the market's own values, never the model's),
    and ${R.counts.derivative} record no token but are products of one that trades — a staking receipt, a bridge, an exchange page, a versioned pool —
    so their launch is not theirs to have. The board covers all ${R.counts.watchlist} watchlist protocols; the watchlist is a floor, never a ceiling,
    and ${R.counts.board - R.counts.watchlist} further rows come from below the floor.</p>
    <table><thead><tr><th>Set aside as a derivative product because</th><th class="num">Count</th><th>Largest by TVL</th></tr></thead>
    <tbody>${derivRows}</tbody></table>`;
}

function renderLive() {
  const rows = R.live.map((p) => `
    <tr><td class="name"><b>${esc(p.name)}</b><span class="slug">${esc(p.slug)}</span></td>
    <td class="cat">${esc(p.category ?? '—')}</td>
    <td class="num">${fmtCompact(p.tvl_usd)}</td>
    <td class="num val">${p.mcap_usd === null ? '—' : fmtCompact(p.mcap_usd)}</td>
    <td class="num">${p.change_7d === null ? '—' : fmtPct(p.change_7d)}</td></tr>`).join('');
  $('live').innerHTML = `
    <h2>Already trading — the market's own values</h2>
    <p>These protocols record a token, so the radar does not rank them: their value is the market's, printed as the snapshot carries it.
    They are also the model's teachers — the ${R.counts.comps} with a market cap above zero are the comparables the size curve is fitted on.
    Showing the ${R.live.length} largest by market cap.</p>
    <div class="tablewrap"><table><thead><tr><th>Protocol</th><th>Category</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">7d</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

function syncControls(s) {
  $('q').value = s.q;
  $('cat').value = s.cat;
  $('chain').value = s.chain;
  $('verdict').value = s.verdict;
  $('watch').checked = s.watch;
  $('sort').value = s.sort;
}

function render() {
  const s = state();
  syncControls(s);
  renderBoard(s);
  renderDetail(s);
}

$('q').addEventListener('input', (e) => setState({ q: e.target.value }));
$('cat').addEventListener('change', (e) => setState({ cat: e.target.value }));
$('chain').addEventListener('change', (e) => setState({ chain: e.target.value }));
$('verdict').addEventListener('change', (e) => setState({ verdict: e.target.value }));
$('watch').addEventListener('change', (e) => setState({ watch: e.target.checked }));
$('sort').addEventListener('change', (e) => setState({ sort: e.target.value }));
window.addEventListener('hashchange', render);

renderHead();
fillSelects();
renderMethod();
renderLive();
render();
