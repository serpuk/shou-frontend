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
  const errors = [], calls = new Set();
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
      let fn = ''; try { fn = JSON.parse(route.request().postData() || '{}').fn || ''; } catch (_) {}
      calls.add(fn);
      const data = Object.prototype.hasOwnProperty.call(FIXTURES, fn) ? FIXTURES[fn] : [];
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data }) });
    }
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
  ];
  const rows = [];
  for (const [name, fn] of checks) { let ok = false; try { ok = await fn(); } catch (_) {} rows.push([ok, name]); }
  await browser.close(); srv.close();
  const failed = rows.filter(r => !r[0]).length + errors.length;
  const out = `### Admin render check — ${failed ? failed + ' failed' : 'all passed'} (${calls.size} admin calls answered from fixtures)\n\n`
    + rows.map(([ok, n]) => `- ${ok ? '✅' : '❌'} ${n}`).join('\n') + '\n' + errors.map(e => `- ❌ ${e}`).join('\n') + '\n';
  console.log(out);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out);
  process.exit(failed ? 1 : 0);
})();
