// Nightly render check for the admin dashboard (app.shou.be/admin), run by .github/workflows/nightly-admin.yml.
//   node .github/nightly/admin-render.js
// Serves this repo's files locally, opens admin/index.html in headless Chromium with a fake token, and answers every
// admin-rpc call with a FIXTURE (nothing reaches production; no token is used). Fails on any page error, a gate
// that stays up, or a key panel that doesn't render its table. Add a fixture + a check for a new panel.
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const ROOT = path.resolve(__dirname, '..', '..');

const today = new Date().toISOString().slice(0, 10);
const days = n => Array.from({ length: n }, (_, i) => new Date(Date.now() + i * 864e5).toISOString().slice(0, 10));
const FIXTURES = {
  // Places cost per property (backend api/_shared/places-meter.js report): two months; the older one has a request type
  // without a known price (→ "price unknown"); a name with markup checks the escaping.
  admin_places_cost: { available: true, currency: 'USD', prices: { nearby: 0.035, text: 0.035, photo: 0.007, details: 0 }, months: [
    { month: today.slice(0, 7), total_calls: 145, cached: 3, cost_usd: 1.36, rows: [
      { key: 'h:1', kind: 'hotel', name: 'Hotel One', slug: 'hotel-one', calls: { nearby: 7, text: 3, photo: 50, details: 2 }, cached: 3, total_calls: 62, cost_usd: 0.7 },
      { key: 'u:2', kind: 'apartment', name: '<img src=x onerror="window.__xss6=1">Flat', slug: 'flat', calls: { nearby: 0, text: 1, photo: 50, details: 0 }, cached: 0, total_calls: 51, cost_usd: 0.385 },
      { key: 'preview', kind: 'preview', name: 'Hotel instant previews (theshou.com/hotels)', slug: null, calls: { nearby: 6, text: 0, photo: 0, details: 0 }, cached: 0, total_calls: 6, cost_usd: 0.21 },
      { key: 'photos:unmatched', kind: 'photos', name: 'Guest-page photos of places no longer in any picks', slug: null, calls: { nearby: 0, text: 0, photo: 26, details: 0 }, cached: 0, total_calls: 26, cost_usd: 0.182 }] },
    { month: '2026-11', total_calls: 4, cached: 0, cost_usd: null, rows: [
      { key: 'h:1', kind: 'hotel', name: 'Hotel One', slug: 'hotel-one', calls: { nearby: 4, text: 0, photo: 0, details: 0 }, cached: 0, total_calls: 4, cost_usd: null }] }] },
  // Billing accounts — VAT report (backend api/_shared/account-invoices.js report): BE + UK rows, a customer name with markup
  // checks the escaping; the probe answers "refused" like Mollie would for an unknown field.
  admin_account_vat_report: { available: true, year: 2026, quarter: 4, from: '2026-10-01', to: '2026-12-31', excluded: 1,
    total: { invoices: 2, net_cents: 8700, vat_cents: 1428, gross_cents: 10128 },
    totals: [{ treatment: 'be', label: 'Belgian VAT 21%', invoices: 1, net_cents: 6800, vat_cents: 1428, gross_cents: 8228 },
      { treatment: 'outside_eu_b2b', label: 'UK — outside the EU (box 47)', invoices: 1, net_cents: 1900, vat_cents: 0, gross_cents: 1900 }],
    rows: [{ invoice_date: '2026-12-21', invoice_number: 'INV-1', customer_name: 'Canal BV', customer_country: 'BE', customer_vat: 'BE0123456789', net_eur: '68,00', vat_rate: '21%', vat_eur: '14,28', gross_eur: '82,28', vat_treatment: 'Belgian VAT 21%', issued_by: 'Mollie' },
      { invoice_date: '2026-12-22', invoice_number: '', customer_name: '<img src=x onerror="window.__xss7=1">Ltd', customer_country: 'GB', customer_vat: 'GB123456789', net_eur: '19,00', vat_rate: '0%', vat_eur: '0,00', gross_eur: '19,00', vat_treatment: 'No Belgian VAT charged — Belgian VAT return box 47 — not in the EC Sales List', issued_by: 'not issued by Mollie (MOLLIE_INVOICING off) — please issue' }],
    csv: '\ufeffinvoice_date;invoice_number\r\n2026-12-21;INV-1\r\n' },
  admin_mollie_invoice_probe: { available: true, http: 422, ok: false, id: null, status: null, vatRateAccepted: null, error: { title: 'Unprocessable Entity', detail: 'Stub: unknown field', field: 'currency' }, sent: {} },
  admin_ingest_ai: { available: true, days: [{ day: today, countries: [
    { country: 'BE', calls: 412, in: 1200000, out: 80000, steps: { classify: 30, tags: 380, activities: 2 }, models: { 'gemini-3.5-flash': { calls: 380, in: 1100000, out: 75000 } } },
    { country: 'GB', calls: 12, in: 40000, out: 900, steps: { classify: 10, activities: 2 }, models: { 'gemini-3.5-flash-lite': { calls: 12, in: 40000, out: 900 } } },
    { country: 'ALL', calls: 30, in: 90000, out: 60000, steps: { translate: 30 }, models: { 'gemini-3.5-flash-lite': { calls: 30, in: 90000, out: 60000 } } }] }] },
  admin_country_coverage: { today, threshold: { cities: 3, perCity: 50, sources: 10 }, belgium_upcoming: 21000, read: 3,
    countries: [{ country: 'GB', events: 1800, next30: 900, sources: 25, feeds: 25, feeds_failing: 1, cities: 4, covered_cities: 1,
      top_cities: [{ city: 'London', n: 1700 }], top3: 1750, coords_pct: 98, approx_pct: 20, ready: false, missing: ['2 more cities with 50+ events'] }] },
  admin_coverage_gaps: { min: 5, days: 7, read: 400, cities: [{ city: 'paris', country: 'FR', today, days: days(7),
    grid: { concerts: [6, 2, 0, 5, 9, 7, 1], theatre: [8, 8, 8, 8, 8, 8, 8] }, total: [20, 12, 9, 15, 22, 18, 6],
    gaps: [{ day: today, interest: 'concerts', n: 0 }], gap_count: 3, cells: 14, by_interest: [{ interest: 'concerts', gap_days: 3, in_season: true }, { interest: 'theatre', gap_days: 0, in_season: true }] }] },
  admin_ai_usage: { available: true, days: [{ day: today, searches: { search: 120, search_cached: 40, 'search_abroad:GB': 3 }, models: { 'gemini-3.5-flash-lite': { calls: 80, in: 400000, out: 20000 } } }], sample: [] },
  admin_countries: ['BE', 'FR', 'GB'],
  // Venue feeds per country (backend api/_shared/venue-registry.js summarize): GB meets the target, FR is short, Belgium has
  // none; NL has no feed at all; a feed error with markup checks the escaping.
  admin_venue_registry: (() => {
    const c = (country, live, o = {}) => ({ country, wave1: ['GB', 'FR', 'NL'].includes(country), target: country === 'BE' ? null : 30, feeds: live + 1,
      by_status: { probation: 0, active: country === 'BE' ? live : 0, covered: 0, collect: country === 'BE' ? 0 : live, disabled: 1 }, other_status: 0,
      live, failing: 1, live_ok: live - 1, meets: country === 'BE' ? null : live >= 30, short: country === 'BE' ? null : Math.max(0, 30 - live), events30: live * 20,
      cities: [{ city: country === 'GB' ? 'London' : country === 'FR' ? 'Paris' : 'Gent', feeds: live + 1, live, failing: 1, events30: live * 20 }],
      list: [{ slug: `feed_${country.toLowerCase()}_x`, name: `Test hall ${country}`, kind: 'ics', status: country === 'BE' ? 'active' : 'collect', city: null, live: true, failing: true,
        fail_streak: 2, last_error: '<img src=x onerror="window.__xss5=1"> HTTP 500', last_run_at: new Date().toISOString(), last_count: 0, events30: 0 }], ...o });
    return { today, soon_days: 30, target: 30, wave1: ['GB', 'FR', 'NL'], only: null, events_read: true, wave1_meeting: 1, wave1_missing: ['NL'],
      countries: [c('GB', 34), c('FR', 12), c('BE', 80)] };
  })(),
  // Traffic (backend api/_shared/hit-counter.js summarize): a path with markup checks the panel escapes visitor-sent text.
  admin_traffic: { available: true, site: 'all', total: 57, total_visits: 21, days: [{ day: today, hits: 57, visits: 21, sites: { 'theshou.com': 40, 'shou.be': 17 }, site_visits: { 'theshou.com': 13, 'shou.be': 8 } }],
    top_pages: [{ path: 'theshou.com/london', hits: 22 }, { path: 'shou.be/e/*', hits: 17 }, { path: 'theshou.com/<img src=x onerror="window.__xss2=1">', hits: 1 }],
    top_events: [{ path: 'shou.be/e/jazz-night-ab12', hits: 9 }],
    top_refs: [{ host: 'direct', hits: 30, ai: null }, { host: 'chatgpt.com', hits: 12, ai: 'ChatGPT' }, { host: 'google.com', hits: 10, ai: null }],
    ai: [{ name: 'ChatGPT', hits: 12 }], ai_total: 12,
    crawlers: [{ name: 'Googlebot', company: 'Google', n: 140, sites: { 'shou.be': 120, 'theshou.com': 20 } }, { name: '<b>ClaudeBot</b>', company: 'Anthropic', n: 5, sites: { 'shou.be': 5 } }],
    top_countries: [{ country: 'BE', visits: 15, hits: 40 }, { country: 'FR', visits: 6, hits: 17 }], browsers: [{ name: 'Chrome', visits: 12 }, { name: 'Safari', visits: 9 }],
    devices: [{ name: 'mobile', visits: 14 }, { name: 'desktop', visits: 7 }],
    destinations: { cities: [{ site: 'theshou.com', city: 'London', country: 'GB', views: 22 }, { site: 'shou.be', city: '<b>Gent</b>', country: 'BE', views: 9 }],
      countries: [{ country: 'GB', views: 22 }, { country: 'BE', views: 9 }], from_to: [{ from: 'BE', to: 'London', to_country: 'GB', views: 7 }] },
    // Clicks out (2026-12-19): a host with markup checks the escaping.
    clicks_total: 9, click_kinds: [{ kind: 'tickets', clicks: 6 }, { kind: 'partner', clicks: 2 }, { kind: 'app', clicks: 1 }],
    top_out_hosts: [{ kind: 'tickets', host: 'ticketmaster.be', clicks: 5 }, { kind: 'partner', host: 'viator.com', clicks: 2 }, { kind: 'tickets', host: '<img src=x onerror="window.__xss3=1">', clicks: 1 }],
    top_out_events: [{ path: 'shou.be/e/jazz-night-ab12', clicks: 4 }],
    // 2026-12-21: page language, one level of drill-down (a referrer with markup checks the escaping), 24 hourly totals.
    languages: [{ lang: 'fr', visits: 9, hits: 20 }, { lang: 'en', visits: 8, hits: 25 }],
    drill: { page_countries: { 'theshou.com/london': [{ key: 'GB', n: 12 }, { key: 'BE', n: 6 }] }, country_pages: { BE: [{ key: 'shou.be/e/*', n: 11 }] },
      ref_countries: { 'google.com': [{ key: 'FR', n: 4 }] }, country_refs: { BE: [{ key: '<img src=x onerror="window.__xss4=1">', n: 2 }] },
      lang_pages: { fr: [{ key: 'theshou.com/paris', n: 14 }, { key: '<b>shou.be/fr</b>', n: 3 }] } },
    hours: Array.from({ length: 24 }, (_, i) => ({ hour: new Date(Date.now() - (23 - i) * 3600e3).toISOString().slice(0, 13), hits: i, visits: Math.floor(i / 2), sites: { 'theshou.com': i, 'shou.be': 0 }, site_visits: { 'theshou.com': Math.floor(i / 2), 'shou.be': 0 } })) },
  // Google Search (backend api/_shared/search-console.js): one property read, one refused; a query with markup.
  admin_search_console: { available: true, days: 28, generated_at: new Date().toISOString(), sites: [
    { site: 'shou.be', property: 'sc-domain:shou.be', from: '2026-11-19', to: today, clicks: 140, impressions: 9200, ctr: 1.5, pages_seen: 3100, pages_seen_capped: false,
      days: [{ day: today, clicks: 9, impressions: 400, position: 14.2 }],
      top_queries: [{ query: 'concerts brussels', clicks: 20, impressions: 800, ctr: 2.5, position: 7.1 }, { query: '<img src=x onerror="window.__xss4=1">', clicks: 1, impressions: 3, ctr: 33.3, position: 2 }],
      top_pages: [{ page: 'https://shou.be/tonight', clicks: 30, impressions: 1200, ctr: 2.5, position: 6.4 }],
      sitemaps: [{ path: 'https://shou.be/sitemap.xml', last_read: new Date().toISOString(), pending: false, errors: 0, warnings: 0, submitted: 26000 }] },
    { site: 'theshou.com', property: 'https://theshou.com/', error: 'Search Console query: HTTP 403 — User does not have sufficient permission' }] },
  admin_sources_overview: { days: [today], sources: [
    { source: 'uitdatabank', type: 'api', health: 'ok', reason: '', interval_h: 12, last_started_at: new Date().toISOString(), last_status: 'success', runs: 2, failures: 0, fetched_last: 9000, fetched_usual: 9000, created: 10, updated_last: 5, spark: [9000], history: [] },
    { source: 'feed_paris_x', type: 'collect', label: 'feed · collect · FR', country: 'FR', health: 'ok', reason: '', interval_h: 24, last_started_at: new Date().toISOString(), last_status: 'success', runs: 1, failures: 0, fetched_last: 40, fetched_usual: 40, created: 0, updated_last: 0, spark: [40], history: [] }] },
  admin_venue_submissions: { pending: [   // one waiting (Belgium view): the "Needs you" list and the Today badge show it
    { id: 'vs-1', venue_name: 'Wachtzaal Test', city: 'Gent', country: 'Belgium', country_code: 'BE', verdict: 'green', kind: 'ics', feed_url: 'https://example.com/cal.ics',
      contact_name: 'Test', contact_email: 'test@example.com', created_at: new Date().toISOString(), report: { events: 12, importable: true } }], decided: [
    { venue_name: 'Salle Test', city: 'Paris', country_code: 'FR', collect: true, status: 'approved', reviewed_at: new Date().toISOString(), source_slug: 'feed_salle_test' },
    { venue_name: 'Zaal Test', city: 'Gent', country_code: 'BE', collect: false, status: 'rejected', reviewed_at: new Date().toISOString() }] },
};
// The country picker (backend api/_shared/admin-country.js): with args.country the backend answers that
// country only. These mimic it, so picking France must show France's rows on every panel.
const BY_COUNTRY = {
  // 'BE' (Belgium picked explicitly, 2026-12-17) = Belgium's own rows, as backend admin-country.js answers; no country = all.
  admin_sources_overview: cc => ({ ...FIXTURES.admin_sources_overview, country: cc, sources: FIXTURES.admin_sources_overview.sources.filter(r => (cc === 'BE' ? !r.country : r.country === cc)) }),
  admin_venue_submissions: cc => ({ pending: cc === 'BE' ? FIXTURES.admin_venue_submissions.pending.filter(s => s.country_code === 'BE') : [],
    decided: FIXTURES.admin_venue_submissions.decided.filter(s => s.country_code === cc), country: cc }),
  // "Is France healthy today?" (backend api/_shared/country-health.js): asked only for a country abroad. A feed reason with
  // markup checks the card escapes it.
  admin_country_health: cc => ({ country: cc, abroad: true, today, ai_day: today, verdict: 'watch',
    reasons: [{ level: 'watch', text: '1 of 3 feeds failing' }, { level: 'info', text: 'country page not ready: 2 more cities with 50+ events' }],
    feeds: { total: 4, active: 3, ok: 2, warn: 0, failing: 1, off: 1, more: 0,
      problems: [{ source: 'feed_paris_x', label: 'feed · collect · ' + cc, health: 'failed', bucket: 'failing', reason: '<img src=x onerror="window.__xss=1"> HTTP 500', last_started_at: new Date().toISOString() }] },
    events: { next7: 410, last7: 400, change_pct: 3, from: today, to: days(7)[6], last_from: today, last_to: today },
    gaps: { count: 20, cells: 56, share_pct: 36, cities: [{ city: 'paris', gap_count: 20, cells: 56, events: 300, worst: [{ interest: 'markets', gap_days: 7 }] }] },
    ai: { search: { available: true, searches: 7, ai: 5, capped: 0 }, ingest: { available: true, calls: 12, in: 40000, out: 900, steps: { classify: 10, activities: 2 } } },
    pages: { country_page: { ready: false, missing: ['2 more cities with 50+ events'], covered_cities: 1, sources: 16, events: 1200, top_cities: [] },
      cities: [{ key: 'paris', name: 'Paris', url: 'https://theshou.com/paris', events_next7: 300, thin: false }] } }),
  admin_venue_registry: cc => ({ ...FIXTURES.admin_venue_registry, only: cc, wave1_missing: cc === 'NL' ? ['NL'] : [],
    countries: FIXTURES.admin_venue_registry.countries.filter(c => c.country === cc) }),
  admin_ai_usage: cc => ({ available: true, country: cc, per_country: true, sample: [],
    days: [{ day: today, searches: { ['search_abroad:' + cc]: 7, ['search_abroad_ai:' + cc]: 5, ['search_abroad_capped:' + cc]: 1, ['search_capped:' + cc]: 4 }, models: {} }] }),
};

function serve() {
  return new Promise(res => {
    const srv = http.createServer((req, rsp) => {
      const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
      if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { rsp.writeHead(404); return rsp.end(); }
      const ext = path.extname(p);
      rsp.writeHead(200, { 'content-type': { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }[ext] || 'application/octet-stream' });
      fs.createReadStream(p).pipe(rsp);
    }).listen(0, () => res(srv));
  });
}

(async () => {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [], calls = new Set(), countryCalls = new Set(), eventReads = [];
  page.on('pageerror', e => errors.push('page error: ' + e.message));
  page.on('console', m => {
    if (m.type() !== 'error') return;
    if (process.env.DEBUG) console.log('console:', m.text());
    if (/reload failed/.test(m.text())) errors.push('dashboard load failed: ' + m.text().slice(0, 200));   // reloadAll's catch
  });
  await page.addInitScript(() => sessionStorage.setItem('shou-bk-token', 'fixture-token'));
  await page.route('**/*', route => {
    const u = route.request().url();
    if (u.startsWith(base) || /^https:\/\/(unpkg\.com|cdn\.jsdelivr\.net)\//.test(u)) return route.continue();   // the page + its libraries
    if (u.includes('/api/admin-rpc')) {
      let fn = '', args = {}; try { const b = JSON.parse(route.request().postData() || '{}'); fn = b.fn || ''; args = b.args || {}; } catch (_) {}
      calls.add(fn);
      const cc = args.country || (fn === 'admin_coverage_gaps' && args.p_country) || null;
      if (cc) countryCalls.add(`${fn}:${cc}`);
      const data = cc && BY_COUNTRY[fn] ? BY_COUNTRY[fn](cc) : Object.prototype.hasOwnProperty.call(FIXTURES, fn) ? FIXTURES[fn] : [];
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data }) });
    }
    if (/\.supabase\.co\/rest\/v1\/events\?/.test(u)) eventReads.push(decodeURIComponent(u));   // the Key numbers' events reads (country scope)
    if (/\.supabase\.co\/rest\//.test(u))   // the panels' public (anon) reads: empty lists, count 0
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '*/0' }, body: '[]' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });   // anything else: empty, never production
  });
  await page.goto(base + '/admin/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => !/Loading/.test(document.getElementById("refreshBtn").textContent), null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1000);
  const checks = [
    ['gate hidden (signed in with the fixture token)', async () => !(await page.isVisible('#gateInput'))],
    ['AI usage, ingest jobs: a row per country', async () => (await page.$$('#ai-ingest table tbody tr')).length === 3 && /United Kingdom/.test(await page.textContent('#ai-ingest'))],
    ['Coverage per country: a table', async () => (await page.$$('#cov-countries table tr')).length >= 2],
    ['Coverage gaps: a grid with red cells', async () => (await page.$$('#gap-cities td.g0')).length >= 1],
    ['AI usage: a table', async () => (await page.$$('#ai-searches table tr')).length >= 2],
    ['Venue feeds per country: a row per country, live vs the target, NL without feeds, errors escaped', async () => {
      const t = await page.textContent('#vr-countries');
      return (await page.$$('#vr-countries table.vr tbody tr')).length === 3 && /34 \/ 30/.test(t) && /meets/.test(t) && /18 short/.test(t)
        && /No feed at all yet: Netherlands/.test(t) && (await page.$$('#vr-countries details.vr-country')).length === 3
        && /<img src=x/.test(t) && (await page.$$('#vr-countries img')).length === 0 && !(await page.evaluate(() => window.__xss5)); }],
    ['Traffic: views per day, top lists, AI assistants', async () => (await page.$$('#traffic-days-tbl table tbody tr')).length === 2
      && /theshou\.com\/london/.test(await page.textContent('#traffic-top')) && /AI assistants: 12/.test(await page.textContent('#traffic-top'))
      && (await page.$$('#traffic-top .tr-grid:not(.tr-who) .tr-col')).length === 3],
    ['Traffic: visits beside views, a chart, the Visits / Page views switch', async () => /21/.test(await page.textContent('#traffic-days-tbl'))
      && await page.evaluate(() => { const c = charts['chart-traffic']; if (!c) return false; const v = c.data.datasets.map(x => x.data[0]).join();
        document.getElementById('traffic-metric').value = 'hits'; document.getElementById('traffic-metric').dispatchEvent(new Event('change'));
        const h = charts['chart-traffic'].data.datasets.map(x => x.data[0]).join(); return v === '8,13' && h === '17,40'; })],
    ['Traffic: countries, browsers and devices', async () => { const t = await page.textContent('.tr-who');
      return /Belgium/.test(t) && /France/.test(t) && /Chrome/.test(t) && /mobile/.test(t) && /67%/.test(t); }],
    ['Traffic: destinations — cities, countries, where from → where to', async () => { const t = await page.textContent('#traffic-dest');
      return /London/.test(t) && /United Kingdom/.test(t) && /Belgium → London/.test(t) && (await page.$$('#traffic-dest b')).length === 0; }],
    ['Traffic: escapes visitor-sent paths', async () => (await page.$$('#traffic-top img')).length === 0 && !(await page.evaluate(() => window.__xss2))],
    ['Traffic: page language + one-level drill-down (page / referrer / country), escaped', async () => {
      const t = await page.textContent('.tr-who');
      if (!/Page language/.test(t) || !/French/.test(t)) return false;
      if ((await page.$$('#traffic-top details.tr-dd')).length < 3) return false;   // London page, google.com, Belgium
      await page.evaluate(() => document.querySelectorAll('#traffic-top details.tr-dd').forEach(x => { x.open = true; }));
      const all = await page.textContent('#traffic-top');
      return all.includes('United Kingdom') && all.includes('shou.be/e/*') && (await page.$$('#traffic-top img')).length === 0 && !(await page.evaluate(() => window.__xss4)); }],
    ['Traffic: a page language opens its pages (escaped)', async () => {
      const dd = await page.$$eval('#traffic-top .tr-who details.tr-dd', ds => ds.map(d => d.textContent));
      const fr = dd.find(t => /^\s*French/.test(t));
      return !!fr && /theshou\.com\/paris\s*14/.test(fr) && /<b>shou\.be\/fr<\/b>/.test(fr);
    }],
    ['Traffic: AI & search crawlers line (escaped)', async () => {
      const t = await page.textContent('#traffic-top [data-crawlers]').catch(() => '');
      return /AI & search crawlers: Googlebot 140/.test(t) && /<b>ClaudeBot<\/b> 5/.test(t);
    }],
    ['Traffic: Last 24 hours = an hourly chart (24 bars)', async () => {
      await page.evaluate(() => { const x = document.getElementById('traffic-days'); x.value = '24h'; x.dispatchEvent(new Event('change')); });
      await page.waitForFunction(() => charts['chart-traffic'] && charts['chart-traffic'].data.labels.length === 24, null, { timeout: 5000 }).catch(() => {});
      const n = await page.evaluate(() => charts['chart-traffic'].data.labels.length);
      const note = (await page.textContent('#traffic-top')).includes('today so far');
      await page.evaluate(() => { const x = document.getElementById('traffic-days'); x.value = '14'; x.dispatchEvent(new Event('change')); });
      await page.waitForFunction(() => charts['chart-traffic'] && charts['chart-traffic'].data.labels.length === 1, null, { timeout: 5000 }).catch(() => {});
      return n === 24 && note; }],
    ['Traffic: clicks out by kind, hosts, ticket clicks per 100 visits, escaped', async () => { const t = await page.textContent('#traffic-clicks');
      return /9 clicks out/.test(t) && /6 to tickets/.test(t) && /28\.6 per 100 visits/.test(t) && /ticketmaster\.be/.test(t) && /Partners \(Viator, Tiqets\)/.test(t)
        && (await page.$$('#traffic-clicks img')).length === 0 && !(await page.evaluate(() => window.__xss3)); }],
    ['Google Search: totals per site, top searches, a refused property, a chart, escaped', async () => { const t = await page.textContent('#gsc-body');
      return /shou\.be/.test(t) && /9,200/.test(t) && /3,100/.test(t) && /concerts brussels/.test(t) && /26k URLs/.test(t) && /HTTP 403/.test(t)
        && await page.evaluate(() => !!charts['chart-gsc']) && (await page.$$('#gsc-body img')).length === 0 && !(await page.evaluate(() => window.__xss4)); }],
    ['All countries (default): both sources, no country sent', async () => (await page.$$('#tbl-runs tr.src-row')).length === 2 && countryCalls.size === 0
      && (await page.inputValue('#countryPicker')) === 'ALL'],
    ['All countries: Key numbers read every country (no country filter)', async () => eventReads.length >= 2 && eventReads.every(u => !/[?&]country=/.test(u))],
    ['All countries (default): no country health card', async () => !(await page.isVisible('#country-health')) && !calls.has('admin_country_health')],
  ];
  const rows = [];
  for (const [name, fn] of checks) { let ok = false; try { ok = await fn(); } catch (_) {} rows.push([ok, name]); }
  // Country picker: France, then back to Belgium (plan I5 "Belgium and France one after the other on each panel").
  const pick = async cc => { await page.selectOption('#countryPicker', cc); await page.waitForTimeout(1200); };
  const frChecks = [
    ['country picker lists Belgium, France, United Kingdom', async () => (await page.$$eval('#countryPicker option', o => o.map(x => x.value))).join() === 'ALL,BE,FR,GB'],
    ['France: every filtered panel asked for FR', async () => ['admin_sources_overview', 'admin_venue_submissions', 'admin_ai_usage', 'admin_coverage_gaps', 'admin_country_health', 'admin_events_per_day', 'admin_events_by_category', 'admin_source_counts', 'admin_top_venues', 'admin_quality_counts', 'admin_machine_translations_per_day', 'admin_translation_health', 'admin_other_candidates', 'admin_venue_registry'].every(f => countryCalls.has(`${f}:FR`))],
    ['France: Venue feeds per country shows France only, opened', async () => (await page.$$eval('#vr-countries table.vr tbody tr', r => r.map(x => x.dataset.cc))).join() === 'FR'
      && (await page.$$('#vr-countries details[open]')).length === 1
      && /^France\|scope-tag cc/.test(await page.$eval('.blk[data-title="Venue feeds per country"] .scope-tag', e => e.textContent + '|' + e.className).catch(() => ''))],
    ['France: country health card with verdict and five parts', async () => (await page.isVisible('#country-health'))
      && /Is France healthy today\?/.test(await page.textContent('#ch-title')) && /watch/.test(await page.textContent('.ch-verdict'))
      && (await page.$$('#ch-body .ch-box')).length === 5 && /410/.test(await page.textContent('#ch-events')) && /READY|not yet/.test(await page.textContent('#ch-pages'))],
    ['France: country health escapes feed text', async () => (await page.$$('#ch-feeds img')).length === 0 && /<img src=x/.test(await page.textContent('#ch-feeds'))
      && !(await page.evaluate(() => window.__xss))],
    ['France: Sources shows the French feed only', async () => (await page.$$eval('#tbl-runs tr.src-row', t => t.map(x => x.dataset.src))).join() === 'feed_paris_x'],
    ['France: AI usage per-country table', async () => /guest pages in France/.test(await page.textContent('#ai-searches')) && (await page.$$('#ai-searches table tr')).length >= 2],
    ['France: AI usage shows the anonymous cap count', async () => /Anonymous over cap/.test(await page.textContent('#ai-searches')) && (await page.$$eval('#ai-searches table tbody tr td', tds => tds.map(t => t.textContent.trim()))).includes('4')],
    ['France: submissions of France only', async () => { const t = await page.textContent('#vs-list'); return /Salle Test/.test(t) && !/Zaal Test/.test(t); }],
    ['France: scope tags — Catalog / Sources / Translations say France, Traffic stays both sites', async () => {
      const tag = t => page.$eval(`.blk[data-title="${t}"] .scope-tag`, e => e.textContent + '|' + e.className).catch(() => '');
      return /^France\|scope-tag cc/.test(await tag('Catalog')) && /^France\|/.test(await tag('Ingestion pipeline')) && /^France\|scope-tag cc/.test(await tag('Translation pipeline')) && /^Both sites \(own filter\)\|scope-tag$/.test(await tag('Traffic')); }],
    ['France: Coverage gaps set to France', async () => (await page.inputValue('#gap-country')) === 'FR'],
  ];
  try { await pick('FR'); } catch (e) { errors.push('picking France failed: ' + e.message); }
  for (const [name, fn] of frChecks) { let ok = false; try { ok = await fn(); } catch (_) {} rows.push([ok, name]); }
  try { await pick('BE'); } catch (e) { errors.push('picking Belgium again failed: ' + e.message); }
  for (const [name, fn] of [
    ['Belgium: only the Belgian source, Key numbers read Belgium (country is null), Catalog tag says Belgium', async () => (await page.$$('#tbl-runs tr.src-row')).length === 1
      && eventReads.slice(-2).every(u => /country=is\.null/.test(u)) && countryCalls.has('admin_sources_overview:BE')
      && /^Belgium\|/.test(await page.$eval('.blk[data-title="Catalog"] .scope-tag', e => e.textContent + '|' + e.className).catch(() => ''))],
    ['Belgium again: Coverage gaps back to all cities', async () => (await page.inputValue('#gap-country')) === ''],
    ['Belgium again: country health card hidden', async () => !(await page.isVisible('#country-health'))],
    // Tabs + folding (2026-12-15): 4 tabs, Today first; a section in another tab shows once its tab is picked.
    ['tabs: 4, Today on, "Needs you" lists the submission to review', async () => (await page.$$('.tab-btn')).length === 4
      && /Today/.test(await page.textContent('.tab-btn.on')) && /1 event submission to review/.test(await page.textContent('#needs'))
      && +(await page.textContent('#badge-today')) >= 1
      && !(await page.isVisible('#traffic-days-tbl'))],
    // Section order (2026-12-17, owner): Key numbers first on Today; ↑ / ↓ move a section, the order is kept after a reload,
    // Reset order puts the tab back.
    ['order: Key numbers is the first section on Today', async () => (await page.$$eval('#pane-today > .blk', b => b.map(x => x.dataset.title)))[0] === 'Key numbers'],
    ['order: ↑ moves a section, kept after a reload, Reset order restores', async () => {
      const titles = () => page.$$eval('#pane-today > .blk', b => b.map(x => x.dataset.title));
      const before = await titles();
      const second = before[1];
      await page.click(`#pane-today > .blk[data-title="${second}"] .blk-move button[data-dir="-1"]`, { force: true });
      const moved = await titles();
      if (moved[0] !== second) return false;
      await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(1500);
      const kept = await titles();
      if (kept[0] !== second) return false;
      await page.click('#order-reset');
      const reset = await titles();
      return reset.join() === before.join();
    }],
    ['tabs: Visitors & AI shows Traffic', async () => { await page.click('.tab-btn[data-tab="visitors"]'); await page.waitForTimeout(200);
      return (await page.isVisible('#traffic-days-tbl')) && !(await page.isVisible('#vs-list')); }],
    ['tabs: a section folds and unfolds', async () => { const h = '.blk[data-title="Traffic"] > .sec-head';
      await page.click(h); const off = !(await page.isVisible('#traffic-days-tbl')); await page.click(h);
      return off && (await page.isVisible('#traffic-days-tbl')); }],
    ['Places cost per property: a table per month, cost, cache, price unknown, escaped', async () => {
      await page.click('.tab-btn[data-tab="business"]'); await page.waitForTimeout(200);
      const t = await page.textContent('#pc-body');
      return (await page.isVisible('#pc-body')) && (await page.$$('#pc-body table.pc')).length === 2 && (await page.$$('#pc-body table.pc tbody tr')).length === 5
        && /Hotel One/.test(t) && /\$0\.70/.test(t) && /\$1\.36/.test(t) && /3 answered from cache/.test(t) && /price unknown/.test(t)
        && /Nearby \$35 \/ 1,000/.test(await page.textContent('#pc-meta'))
        && /<img src=x/.test(t) && (await page.$$('#pc-body img')).length === 0 && !(await page.evaluate(() => window.__xss6)); }],
    ['Billing accounts — VAT report: on demand, totals per treatment, CSV, escaped; the probe shows Mollie\'s answer', async () => {
      await page.click('.tab-btn[data-tab="business"]'); await page.waitForTimeout(200);
      if (calls.has('admin_account_vat_report') || calls.has('admin_mollie_invoice_probe')) return false;   // never at load
      await page.click('#bv-load'); await page.waitForTimeout(400);
      const t = await page.textContent('#bv-body');
      const ok = /Belgian VAT 21%/.test(t) && /box 47/.test(t) && /€14,28/.test(t) && /1 test-account invoice/.test(await page.textContent('#bv-meta'))
        && !(await page.isDisabled('#bv-csv')) && (await page.$$('#bv-body img')).length === 0 && !(await page.evaluate(() => window.__xss7));
      page.once('dialog', d => d.accept());
      await page.click('#bv-probe'); await page.waitForTimeout(400);
      return ok && /refused it \(HTTP 422\)/.test(await page.textContent('#bv-probe-out')); }],
    ['tabs: every section landed in a tab', async () => (await page.$$eval('main > :not(.tab-pane)', els => els.length)) === 0
      && (await page.$$('.tab-pane .blk')).length >= 13],
  ]) { let ok = false; try { ok = await fn(); } catch (_) {} rows.push([ok, name]); }
  await browser.close(); srv.close();
  const failed = rows.filter(r => !r[0]).length + errors.length;
  const out = `### Admin render check — ${failed ? failed + ' failed' : 'all passed'} (${calls.size} admin calls answered from fixtures)\n\n`
    + rows.map(([ok, n]) => `- ${ok ? '✅' : '❌'} ${n}`).join('\n') + '\n' + errors.map(e => `- ❌ ${e}`).join('\n') + '\n';
  console.log(out);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out);
  process.exit(failed ? 1 : 0);
})();
