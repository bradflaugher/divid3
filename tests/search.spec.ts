import { test, expect, Page, Route } from '@playwright/test';

/**
 * E2E tests for the semantic-routing search page.
 *
 * Conventions used throughout:
 *   - The page is loaded as `/index.html` directly. `serve.json`
 *     disables cleanUrls so the URL (and its query string) is preserved.
 *     Cloudflare Pages 308-redirects `/index.html` → `/` *with*
 *     the query string in production, so the canonical URL there is
 *     `/`; both work.
 *   - Tests that need the model loaded use `waitForModelReady`. Each
 *     Playwright test gets a fresh browser context, so every test
 *     re-downloads the model (~22 MB) from the local server. That's
 *     fine — `playwright.config.ts` sets `workers: 2` in CI to keep
 *     the wall-clock time bounded.
 *   - We assert structured state via `data-*` attributes (`#status
 *     [data-state]`, `body[data-engine]`, `.score-row[data-engine]`)
 *     so refactors of user-facing copy don't break tests.
 *   - For "did we navigate" assertions we match the destination
 *     hostname plus an encoding-agnostic substring of the query string,
 *     so the tests don't care whether the engine uses `+` or `%20` for
 *     spaces.
 */

const PATH = '/index.html';
const MODEL_TIMEOUT = 60_000;

async function waitForModelReady(page: Page) {
  await expect(page.locator('#status')).toHaveAttribute(
    'data-state', 'ready', { timeout: MODEL_TIMEOUT },
  );
}

/** Block the route timer so a slow Playwright click can't race it.
 *  Historically the overlay had a 4s redirect countdown; the timer is
 *  gone, but this helper stays as a defensive shim in case a regression
 *  adds one back. (See the "?q= overlay does NOT auto-navigate" test.) */
async function freezeRouteTimer(page: Page) {
  await page.addInitScript(() => {
    const orig = window.setTimeout;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).setTimeout = (fn: TimerHandler, ms?: number, ...args: any[]) => {
      if (ms === 4000) return 0;     // legacy route-delay timer — never fires
      return orig(fn, ms, ...args);
    };
  });
}

/** Answer navigations to the default AI, news and maps sites (and X /
 *  Claude) with a stub page. Some sit behind sign-in or bot challenges
 *  that refuse headless browsers, and all of them are slow third parties,
 *  so these specs check the URL we built instead. */
async function stubDestinations(page: Page) {
  await page.route(/^https:\/\/(x\.com|claude\.ai|search\.brave\.com|apnews\.com|www\.openstreetmap\.org)\//, (route: Route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>stub</title>' }));
}

// ───────────────────────────────────────────────────────────────────────
// Boot
// ───────────────────────────────────────────────────────────────────────
test.describe('search router — boot', () => {
  test('model loads and status dot reaches the ready state', async ({ page }) => {
    await page.goto(PATH);
    await waitForModelReady(page);
    await expect(page.locator('#status')).toHaveClass(/ready/);
    await expect(page.locator('#status')).toHaveAttribute('title', 'Embedding Model Ready');
    await expect(page.locator('#error-banner')).not.toHaveClass(/active/);
  });

  test('no console errors on a clean load', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    page.on('pageerror', err => errors.push(err.message));

    await page.goto(PATH);
    await waitForModelReady(page);
    // WebKit warns once that it doesn't recognize the
    // `interactive-widget` viewport key; that's expected (Chromium
    // honors it, WebKit ignores it harmlessly) and is filtered here.
    const real = errors.filter(e => !/interactive-widget/i.test(e));
    expect(real, `unexpected console errors:\n${real.join('\n')}`).toEqual([]);
  });

  test('input is autofocused and accessible', async ({ page }) => {
    await page.goto(PATH);
    // Autofocus might not fire in headless without a real focus event,
    // but the attribute and ARIA must be present for assistive tech.
    const search = page.locator('#search');
    await expect(search).toHaveAttribute('aria-label', /.+/);
    await expect(search).toHaveAttribute('autofocus', '');
    // Loading overlay disappears once the model is ready.
    await waitForModelReady(page);
    await expect(page.locator('#loading')).not.toHaveClass(/active/);
  });

  test('embeddings.json is fetched cleanly and fingerprinted at deploy time', async ({ page }) => {
    // Source HTML uses clean `/search-embeddings.json` paths; deploy-time
    // `scripts/fingerprint_assets.py` stamps `?v=<sha256[:8]>` so a stale
    // cached JSON can't be served alongside a refreshed index.html.
    const requested: string[] = [];
    page.on('request', r => {
      if (r.url().includes('/search-embeddings.json')) requested.push(r.url());
    });
    await page.goto(PATH);
    await waitForModelReady(page);
    expect(requested.length).toBeGreaterThan(0);
    expect(requested[0]).toMatch(/\/search-embeddings\.json(\?v=[0-9a-f]{8})?$/);
  });
});

// ───────────────────────────────────────────────────────────────────────
// Bangs (rule-based, no model needed)
// ───────────────────────────────────────────────────────────────────────
test.describe('search router — bang shortcuts', () => {
  // Encoding-agnostic destination check: assert hostname + a substring
  // that survives both `+` and `%20` (engines vary).
  const cases: {
    input: string;
    engine: string;
    host: RegExp;
    qParam: string;
    qFragment: string;
  }[] = [
    { input: '!yt lofi hip hop',   engine: 'youtube:youtube', host: /(^|\.)youtube\.com$/,      qParam: 'search_query', qFragment: 'lofi' },
    { input: '!gr election news',  engine: 'ai',          host: /^search\.brave\.com$/,   qParam: 'q',            qFragment: 'election' },
    { input: '!i black hole',      engine: 'images',      host: /(^|\.)bing\.com$/,         qParam: 'q',            qFragment: 'black' },
    { input: '!p quantum gravity', engine: 'ai',          host: /^search\.brave\.com$/,   qParam: 'q',            qFragment: 'quantum' },
    // Aliases (different prefix → same engine):
    { input: '!y dancing dog',     engine: 'youtube:youtube', host: /(^|\.)youtube\.com$/,      qParam: 'search_query', qFragment: 'dancing' },
    { input: '!img nebula',        engine: 'images',      host: /(^|\.)bing\.com$/,         qParam: 'q',            qFragment: 'nebula' },
    { input: '!ddg climate news',  engine: 'ddg:ddglite', host: /(^|\.)duckduckgo\.com$/,   qParam: 'q',            qFragment: 'climate' },
    { input: '!g trending on x',   engine: 'ai',          host: /^search\.brave\.com$/,   qParam: 'q',            qFragment: 'trending' },
    { input: '!x election night',  engine: 'x:x',         host: /(^|\.)x\.com$/,           qParam: 'q',            qFragment: 'election' },
    { input: '!tw world cup',      engine: 'x:x',         host: /(^|\.)x\.com$/,           qParam: 'q',            qFragment: 'world' },
    { input: '!lumo rust vs go',   engine: 'ai:lumo',     host: /(^|\.)lumo\.proton\.me$/, qParam: 'q',            qFragment: 'rust' },
    { input: '!eb vintage lens',   engine: 'ebay:ebay',   host: /(^|\.)ebay\.com$/,         qParam: '_nkw',         qFragment: 'vintage' },
    // Route bangs follow the user's destination pick (defaults here).
    { input: '!v cat videos',      engine: 'youtube',     host: /(^|\.)youtube\.com$/,      qParam: 'search_query', qFragment: 'cat' },
    { input: '!news election',     engine: 'x',           host: /^apnews\.com$/,          qParam: 'q',            qFragment: 'election' },
    { input: '!m coffee shops',    engine: 'maps',        host: /^www\.openstreetmap\.org$/, qParam: 'query',     qFragment: 'coffee' },
  ];

  for (const c of cases) {
    test(`bang "${c.input.split(' ')[0]}" → ${c.engine}`, async ({ page, isMobile }) => {
      // Bang routing logic is engine-agnostic; we already prove it on
      // Chromium / Firefox / WebKit. Mobile-safari runs through the same
      // path but adds the overlay-tap step, which makes the inter-test
      // resource contention (slow third-party destinations: eBay anti-bot,
      // Maps consent interstitials, etc.) bite hard enough to flake.
      // The mobile-overlay behavior is independently exercised in
      // mobile-and-webkit.spec.ts:`pressing Enter on mobile runs the model
      // once and shows the routing overlay`.
      test.skip(isMobile, 'bang routing covered on desktop projects; mobile overlay covered separately');

      // Stubs the AI / news / maps sites; other destinations load for real.
      await stubDestinations(page);
      await page.goto(PATH);
      // Bangs short-circuit the model entirely, so no need to wait for it.
      const search = page.locator('#search');
      await search.fill(c.input);
      await expect(page.locator('body')).toHaveAttribute('data-engine', c.engine);

      const navPromise = page.waitForURL(url => {
        const u = new URL(url.toString());
        if (!c.host.test(u.hostname)) return false;
        // Lumo reads its query from the fragment (`#q=`), the rest from
        // the query string.
        const qs = u.searchParams.get(c.qParam)
          ?? new URLSearchParams(u.hash.slice(1)).get(c.qParam) ?? '';
        return decodeURIComponent(qs).includes(c.qFragment);
      }, { timeout: 15_000, waitUntil: 'commit' });
      await search.press('Enter');
      await navPromise;
    });
  }

  test('"!yt" with no follow-up query still routes (empty q is fine)', async ({ page, isMobile }) => {
    test.skip(isMobile, 'bang routing covered on desktop projects; mobile overlay covered separately');
    await page.goto(PATH);
    const search = page.locator('#search');
    await search.fill('!yt');
    await expect(page.locator('body')).toHaveAttribute('data-engine', 'youtube:youtube');

    // waitUntil:'commit' matches as soon as the URL changes — we don't
    // need to wait for the destination page to finish loading. Headless
    // WebKit on Linux occasionally crashes mid-load on m.youtube.com,
    // which would fail this test even though the redirect itself worked.
    // Same approach used in the parametrized bang tests above.
    const navPromise = page.waitForURL(/youtube\.com/, { timeout: 15_000, waitUntil: 'commit' });
    await search.press('Enter');
    await navPromise;
  });

  test('retired Wirecutter bangs (!wc, !nyt) no longer route to Wirecutter', async ({ page, isMobile }) => {
    test.skip(isMobile, 'mobile defers semantic classification to Enter; this test asserts the live preview path');
    await page.goto(PATH);
    await waitForModelReady(page);
    const search = page.locator('#search');
    for (const q of ['!wc usb cable', '!nyt mattress']) {
      await search.fill(q);
      // Unknown bang → falls through to normal classification.
      await expect(page.locator('body')).toHaveAttribute('data-engine', /.+/, { timeout: 15_000 });
      await expect(page.locator('body')).not.toHaveAttribute('data-engine', 'wirecutter');
    }
    await expect(page.locator('#scores .score-row[data-engine="wirecutter"]')).toHaveCount(0);
  });

  test('Object.prototype names are not bangs ("!constructor x" does not throw)', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(PATH);
    const search = page.locator('#search');
    for (const q of ['!constructor x', '!__proto__ x', '!toString x']) {
      await search.fill(q);
      await page.waitForTimeout(400);
    }
    expect(errors).toEqual([]);
  });

  test('unknown bang keeps its token in the outgoing query', async ({ page, isMobile }) => {
    test.skip(isMobile, 'desktop Enter routes immediately; mobile overlay covered separately');
    // Stub every off-site navigation so the test doesn't depend on which
    // engine the classifier picks, only on the query it sends.
    await page.route(url => url.hostname !== 'localhost', r =>
      r.request().isNavigationRequest() ? r.fulfill({ body: 'ok' }) : r.continue());
    await page.goto(PATH);
    const search = page.locator('#search');
    await search.fill('!nope foo');
    const navPromise = page.waitForURL(url => url.hostname !== 'localhost', { timeout: 30_000, waitUntil: 'commit' });
    await search.press('Enter');
    await navPromise;
    expect(decodeURIComponent(page.url().replace(/\+/g, ' '))).toContain('!nope foo');
  });

  test('unknown bang ("!nope foo") falls back to semantic / DDG', async ({ page, isMobile }) => {
    test.skip(isMobile, 'mobile defers semantic classification to Enter; this test asserts the live preview path');
    await page.goto(PATH);
    await waitForModelReady(page);
    await page.locator('#search').fill('!nope foo');
    // Semantic classifier picks something — but it must NOT be a bang
    // miss that crashes the page.
    await expect(page.locator('body')).toHaveAttribute('data-engine', /.+/, { timeout: 15_000 });
  });
});

// ───────────────────────────────────────────────────────────────────────
// ?q= entry-point redirect
// ───────────────────────────────────────────────────────────────────────
test.describe('search router — query parameter redirect', () => {
  test('?q=!yt+lofi shows routing overlay with override buttons', async ({ page }) => {
    await freezeRouteTimer(page);
    await page.goto(`${PATH}?q=!yt+lofi`);
    await expect(page.locator('#overlay')).toBeVisible({ timeout: MODEL_TIMEOUT });
    await expect(page.locator('#engine-display')).toHaveText('YouTube');
    // Override buttons should render (all engines except 'direct').
    const btns = page.locator('#override-engines .override-btn');
    await expect(btns).toHaveCount(7, { timeout: 5_000 });
    // The selected engine should be highlighted.
    await expect(page.locator('#override-engines .override-btn.selected')).toHaveAttribute('data-engine', 'youtube:youtube');
  });

  test('?q=!yt+lofi cancel keeps user on page', async ({ page }) => {
    await freezeRouteTimer(page);
    await page.goto(`${PATH}?q=!yt+lofi`);
    await expect(page.locator('#overlay')).toBeVisible({ timeout: MODEL_TIMEOUT });

    await page.locator('#cancel').click();
    await expect(page.locator('#overlay')).toBeHidden();
    expect(page.url()).toContain('/index.html?q=!yt+lofi');
    await expect(page.locator('#search')).toHaveValue('!yt lofi');
    await expect(page.locator('#search')).toBeFocused();
  });

  test('?q=!yt+lofi shows YouTube in overlay', async ({ page }) => {
    await freezeRouteTimer(page);
    await page.goto(`${PATH}?q=!yt+lofi`);
    await expect(page.locator('#overlay')).toBeVisible({ timeout: MODEL_TIMEOUT });
    await expect(page.locator('#engine-display')).toHaveText('YouTube');
  });

  test('?q=how+to+fix+a+flat+tire shows overlay with semantic engine', async ({ page }) => {
    await freezeRouteTimer(page);
    // "not DDG" is the proxy for "the semantic model actually classified
    // this" (DDG is also the everything-fallback engine), so the query must
    // be one whose CORRECT destination is non-DDG by a wide margin — a
    // hands-on how-to that's best answered by video. Simple recipe lookups
    // ("how to make pizza") intentionally route to DDG, so don't use one.
    await page.goto(`${PATH}?q=how+to+fix+a+flat+tire`);
    await expect(page.locator('#overlay')).toBeVisible({ timeout: MODEL_TIMEOUT });
    const name = await page.locator('#engine-display').textContent();
    expect(name).toBeTruthy();
    expect(name!.trim().length).toBeGreaterThan(0);
    expect(name).not.toBe('DuckDuckGo (html)');
  });

  test('?q= (empty) does not redirect and shows the page', async ({ page }) => {
    await page.goto(`${PATH}?q=`);
    await waitForModelReady(page);
    await expect(page).toHaveURL(/\/index\.html\?q=$/);
    await expect(page.locator('#search')).toBeVisible();
  });

  test('Enter on desktop navigates immediately without overlay', async ({ page, isMobile }) => {
    test.skip(isMobile, 'mobile policy: Enter always opens the choose-destination overlay');
    await page.goto(PATH);
    const search = page.locator('#search');
    await search.fill('!yt cats');

    // We expect navigation to YouTube without the overlay appearing.
    const navPromise = page.waitForURL(/youtube\.com/, { timeout: MODEL_TIMEOUT, waitUntil: 'commit' });
    await search.press('Enter');

    await expect(page.locator('#overlay')).toBeHidden();
    await navPromise;
  });

  test('?q=%20%20 (whitespace only) does not redirect either', async ({ page }) => {
    // Same trim logic that empty-?q= takes; no navigation away.
    await page.goto(`${PATH}?q=%20%20`);
    await waitForModelReady(page);
    await expect(page.locator('#search')).toBeVisible();
    expect(page.url()).toContain('/index.html?q=');
  });

  test('?q=<domain> is not an open redirect: overlay asks before leaving', async ({ page }) => {
    // Regression: `direct` used to skip the overlay on ?q= too, so
    // divid3.com/?q=evil.example/login bounced visitors straight there.
    await page.route('https://example.com/**', r => r.fulfill({ body: 'ok' }));
    await freezeRouteTimer(page);
    await page.goto(`${PATH}?q=example.com/login`);
    await expect(page.locator('#overlay')).toBeVisible({ timeout: MODEL_TIMEOUT });
    expect(new URL(page.url()).hostname).toBe('localhost');

    const open = page.locator('#override-engines .override-btn[data-engine="direct"]');
    await expect(open).toHaveText('Open example.com');
    await expect(open).toHaveClass(/selected/);

    const navPromise = page.waitForURL(/^https:\/\/example\.com\/login$/, { timeout: 15_000, waitUntil: 'commit' });
    await open.click();
    await navPromise;
  });

  test('?q= override button routes immediately to chosen engine', async ({ page }) => {
    await freezeRouteTimer(page);
    await page.goto(`${PATH}?q=lofi+beats`);
    await expect(page.locator('#overlay')).toBeVisible({ timeout: MODEL_TIMEOUT });

    // No Wirecutter destination is offered anymore.
    await expect(page.locator('#override-engines .override-btn[data-engine="wirecutter"]')).toHaveCount(0);

    // Click the Bing Images override button — should route there immediately.
    const navPromise = page.waitForURL(/bing\.com\/images/, { timeout: 15_000, waitUntil: 'commit' });
    await page.locator('#override-engines .override-btn[data-engine="images"]').click();
    await navPromise;
  });
});

// ───────────────────────────────────────────────────────────────────────
// Direct URL detection
// ───────────────────────────────────────────────────────────────────────
test.describe('search router — direct URL detection', () => {
  test('"bing.com" classifies as Direct Link (rule-based, no model needed)', async ({ page }) => {
    await page.goto(PATH);
    await page.locator('#search').fill('bing.com');
    await expect(page.locator('body')).toHaveAttribute('data-engine', 'direct');
    await expect(page.locator('#hint')).toHaveText('Direct Link');
  });

  test('"bing.com/search" (domain + path) classifies as Direct Link', async ({ page }) => {
    await page.goto(PATH);
    await page.locator('#search').fill('bing.com/search');
    await expect(page.locator('body')).toHaveAttribute('data-engine', 'direct');
  });

  test('"localhost:3000" classifies as Direct Link', async ({ page }) => {
    await page.goto(PATH);
    await page.locator('#search').fill('localhost:3000');
    await expect(page.locator('body')).toHaveAttribute('data-engine', 'direct');
  });

  test('"httpbin.org" (bare domain starting with "http") navigates to https://httpbin.org', async ({ page }) => {
    // Regression: a `startsWith('http')` scheme check passed this through
    // unprefixed, so location.replace resolved it relative to divid3.
    await page.route('https://httpbin.org/**', r => r.fulfill({ body: 'ok' }));
    await page.goto(PATH);
    const search = page.locator('#search');
    await search.fill('httpbin.org');
    await expect(page.locator('body')).toHaveAttribute('data-engine', 'direct');
    const navPromise = page.waitForURL(/^https:\/\/httpbin\.org\/?$/, { timeout: 15_000, waitUntil: 'commit' });
    await search.press('Enter');
    await navPromise;
  });

  test('file names ("node.js", "package.json") are NOT Direct Links', async ({ page }) => {
    await page.goto(PATH);
    const search = page.locator('#search');
    for (const q of ['node.js', 'package.json', 'index.html']) {
      await search.fill(q);
      await page.waitForTimeout(400);
      await expect(page.locator('body')).not.toHaveAttribute('data-engine', 'direct');
    }
  });

  test('"bing.com cool search" (with space) does NOT classify as Direct Link', async ({ page }) => {
    await page.goto(PATH);
    await waitForModelReady(page);
    await page.locator('#search').fill('bing.com cool search');
    // Should land somewhere semantic — but never "direct".
    await expect(page.locator('body')).not.toHaveAttribute('data-engine', 'direct');
  });

  test('Enter on "bing.com" navigates to https://bing.com', async ({ page }) => {
    await page.goto(PATH);
    const search = page.locator('#search');
    await search.fill('bing.com');

    // Direct URLs bypass the choose-destination overlay on every platform
    // (you typed the URL, you don't need to pick again).
    const navPromise = page.waitForURL(/^https?:\/\/(www\.)?bing\.com\/?.*$/, { timeout: 15_000, waitUntil: 'commit' });
    await search.press('Enter');
    await navPromise;
  });
});

// ───────────────────────────────────────────────────────────────────────
// Semantic routing
// ───────────────────────────────────────────────────────────────────────
test.describe('search router — semantic routing', () => {
  // The whole live semantic-routing UX is desktop-only by policy: on
  // mobile, hint + scores never light up during typing because the model
  // doesn't run until Enter. Skip these tests on the mobile project; the
  // mobile-specific behavior is covered in mobile-and-webkit.spec.ts.

  test('"how to fix a flat tire" routes to a non-default engine and shows scores', async ({ page, isMobile }) => {
    test.skip(isMobile, 'live inference is desktop-only; mobile policy covered separately');

    await page.goto(PATH);
    await waitForModelReady(page);

    await page.locator('#search').fill('how to fix a flat tire');

    await expect(page.locator('#hint')).toHaveClass(/active/);
    await expect(page.locator('#scores')).toHaveClass(/active/);

    // 7 score rows (one per route in the embeddings file).
    await expect(page.locator('#scores .score-row')).toHaveCount(7);
    // Every row labels itself with its engine key for the test hook.
    await expect(page.locator('#scores .score-row[data-engine]')).toHaveCount(7);
    // Exactly one row is marked best.
    await expect(page.locator('#scores .score-fill.best')).toHaveCount(1);

    // The body data-engine should match the engine named in the hint.
    const engine = await page.locator('body').getAttribute('data-engine');
    expect(engine).not.toBeNull();
    const expectedName = await page.locator(`#scores .score-row[data-engine="${engine}"] .score-label`).textContent();
    await expect(page.locator('#hint')).toHaveText(expectedName!.trim());
  });

  // End-to-end spec for the live semantic router: unambiguous queries
  // per destination. The offline counterpart (with many more cases and
  // benchmark accuracy floors) is tests/unit/test_routing.py.
  const semanticCases: { query: string; engine: string }[] = [
    { query: 'thai food near me',                engine: 'maps' },
    { query: 'explain how a heat pump works',    engine: 'ai' },
    { query: 'taylor swift official music video', engine: 'youtube' },
    { query: 'pictures of snow leopards',        engine: 'images' },
    { query: 'latest news on the mars mission',  engine: 'x' },
    { query: 'honest opinions on the pixel watch', engine: 'x' },
    { query: 'react documentation hooks',        engine: 'ddg' },
    { query: 'used thinkpad x1 carbon',          engine: 'ebay' },
    { query: 'best cordless vacuum for stairs',   engine: 'ddg' },
  ];
  test('semantic routing table: each query lands on its expected engine', async ({ page, isMobile }) => {
    test.skip(isMobile, 'live inference is desktop-only');

    await page.goto(PATH);
    await waitForModelReady(page);
    const search = page.locator('#search');
    for (const c of semanticCases) {
      await search.fill(c.query);
      await expect(page.locator('body'), c.query).toHaveAttribute('data-engine', c.engine, { timeout: 10_000 });
    }
  });

  test('clearing input hides the hint and scores', async ({ page, isMobile }) => {
    test.skip(isMobile, 'live inference is desktop-only');

    await page.goto(PATH);
    await waitForModelReady(page);

    const search = page.locator('#search');
    await search.fill('pizza near me');
    await expect(page.locator('#hint')).toHaveClass(/active/);

    await search.fill('');
    await expect(page.locator('#hint')).not.toHaveClass(/active/);
    await expect(page.locator('#scores')).not.toHaveClass(/active/);
    await expect(page.locator('body')).not.toHaveAttribute('data-engine', /.+/);
  });

  test('changing the query updates the engine (no stale UI)', async ({ page, isMobile }) => {
    test.skip(isMobile, 'live inference is desktop-only');

    await page.goto(PATH);
    await waitForModelReady(page);

    const search = page.locator('#search');
    await search.fill('pizza near me');
    await expect(page.locator('body')).toHaveAttribute('data-engine', /.+/, { timeout: 10_000 });
    const first = await page.locator('body').getAttribute('data-engine');

    await search.fill('!eb transformers.js');
    await expect(page.locator('body')).toHaveAttribute('data-engine', 'ebay:ebay');
    expect(first).not.toBe('ebay:ebay');
  });

  test('rapid-fire keystrokes settle on the latest query (hintSeq race fix)', async ({ page, isMobile }) => {
    test.skip(isMobile, 'live inference is desktop-only — race fix only applies to live typing');
    // Type four queries back-to-back faster than the 220 ms debounce;
    // the final settled engine must reflect the LAST query, not any
    // older one whose inference resolved later.
    await page.goto(PATH);
    await waitForModelReady(page);

    const search = page.locator('#search');
    await search.fill('cats');
    await search.fill('dogs');
    await search.fill('pizza');
    await search.fill('!eb transformers.js');     // unambiguous final state
    await expect(page.locator('body')).toHaveAttribute('data-engine', 'ebay:ebay', { timeout: 5_000 });
    await expect(page.locator('#hint')).toHaveText('eBay');
  });
});

// ───────────────────────────────────────────────────────────────────────
// Cancel / Escape
// ───────────────────────────────────────────────────────────────────────
test.describe('search router — cancel button', () => {
  test('cancel stops the redirect and refocuses the input', async ({ page }) => {
    await freezeRouteTimer(page);
    await page.goto(`${PATH}?q=!yt+lofi`);
    await expect(page.locator('#overlay')).toBeVisible({ timeout: MODEL_TIMEOUT });

    await page.locator('#cancel').click();

    await expect(page.locator('#overlay')).toBeHidden();
    expect(page.url()).toContain('?q=!yt+lofi');
    const search = page.locator('#search');
    await expect(search).toHaveValue('!yt lofi');
    await expect(search).toBeFocused();

    await page.waitForTimeout(2_000);
    expect(page.url()).toContain('?q=!yt+lofi');
  });

  test('Escape key cancels the same way the button does', async ({ page }) => {
    await freezeRouteTimer(page);
    await page.goto(`${PATH}?q=!yt+cats`);
    await expect(page.locator('#overlay')).toBeVisible({ timeout: MODEL_TIMEOUT });

    // Escape from anywhere should close the overlay.
    await page.keyboard.press('Escape');
    await expect(page.locator('#overlay')).toBeHidden();
    await expect(page.locator('#search')).toBeFocused();
  });

  test('rapid double-Enter navigates immediately', async ({ page, isMobile }) => {
    // If the overlay is already active, Enter routes immediately to whatever
    // is currently selected. On mobile the initial overlay-open path is the
    // only way to reach a route from a `?q=` URL, so this also exercises
    // the post-open Enter shortcut.
    test.skip(isMobile, 'mobile users tap the override button; Enter-in-overlay is desktop-only');
    await page.goto(`${PATH}?q=!yt+lofi`);
    await expect(page.locator('#overlay')).toBeVisible({ timeout: MODEL_TIMEOUT });

    const search = page.locator('#search');
    await search.focus();

    // waitUntil: 'commit' so a post-nav YouTube crash on headless WebKit
    // doesn't fail the routing assertion.
    const navPromise = page.waitForURL(/youtube\.com/, { timeout: 15_000, waitUntil: 'commit' });
    await search.press('Enter');
    await navPromise;
  });

  test('?q= overlay does NOT auto-navigate — user must tap a destination', async ({ page }) => {
    // The choose-don't-autoroute policy: opening any ?q= URL must show
    // the overlay and stay there until the user explicitly picks an
    // engine. No countdown, no setTimeout, no surprise navigation.
    const initialURL = `${PATH}?q=!yt+lofi`;
    await page.goto(initialURL);
    await expect(page.locator('#overlay')).toBeVisible({ timeout: MODEL_TIMEOUT });

    // Give the page plenty of time to fire a stray route timer if one
    // somehow regressed back into existence. We deliberately do NOT
    // freezeRouteTimer here — we want any rearmed timer to actually fire.
    await page.waitForTimeout(6_000);

    // Still on the same URL, overlay still visible, no navigation.
    expect(page.url()).toContain('?q=!yt+lofi');
    await expect(page.locator('#overlay')).toBeVisible();
  });
});

// ───────────────────────────────────────────────────────────────────────
// Mobile keyboard awareness
//
// On mobile the scores panel now renders *inline* under the input
// (inside `.input-wrap`) rather than as a fixed-position bottom strip,
// so the old "scores panel lifts above the simulated keyboard"
// assertion no longer applies — the inline panel moves with the
// document, not via `bottom`. Instead, we assert two cleaner
// invariants of the new layout:
//   1. The visualViewport handler still updates `--keyboard-inset` so
//      the desktop fixed-bottom layout (and the footer-links offset)
//      can react to the soft keyboard.
//   2. The footer links collapse out of view (`opacity: 0`) once the
//      keyboard is detected on mobile, so they can never collide with
//      the inline scores chips.
// ───────────────────────────────────────────────────────────────────────
test.describe('search router — mobile keyboard awareness', () => {
  async function simulateKeyboard(page: Page, insetPx: number) {
    await page.evaluate((px: number) => {
      const vv = window.visualViewport!;
      Object.defineProperty(vv, 'height',    { configurable: true, value: window.innerHeight - px });
      Object.defineProperty(vv, 'offsetTop', { configurable: true, value: 0 });
      vv.dispatchEvent(new Event('resize'));
    }, insetPx);
  }

  test('--keyboard-inset CSS variable updates when the visualViewport shrinks', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });   // iPhone 14
    await page.goto(PATH);
    await waitForModelReady(page);

    const readInset = () => page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--keyboard-inset').trim()
    );

    expect(parseFloat(await readInset())).toBe(0);
    await simulateKeyboard(page, 350);
    await expect.poll(async () => parseFloat(await readInset())).toBeGreaterThan(300);
  });

  test('footer links hide and body[data-keyboard="open"] is set when keyboard is up', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(PATH);
    await waitForModelReady(page);

    // Before the keyboard appears, footer fades in via the `.visible`
    // class. The opacity transition is 0.3s, so poll until the
    // post-transition value is observed.
    await expect(page.locator('.footer-links')).toHaveClass(/visible/);
    await expect.poll(async () => parseFloat(
      await page.locator('.footer-links').evaluate(el => getComputedStyle(el).opacity)
    ), { timeout: 2_000 }).toBeGreaterThan(0);

    await simulateKeyboard(page, 350);
    await expect(page.locator('body')).toHaveAttribute('data-keyboard', 'open');
    await expect.poll(async () => parseFloat(
      await page.locator('.footer-links').evaluate(el => getComputedStyle(el).opacity)
    )).toBe(0);
  });
});

// ───────────────────────────────────────────────────────────────────────
// Error handling: model load failure
// ───────────────────────────────────────────────────────────────────────
test.describe('search router — model load failure', () => {
  /** Make any fetch of search-embeddings.json fail with a 500. */
  async function breakEmbeddings(page: Page) {
    await page.route('**/search-embeddings.json*', (route: Route) => {
      route.fulfill({ status: 500, body: 'simulated failure' });
    });
  }

  test('embeddings 500 → status=keyword, error banner with Retry button', async ({ page }) => {
    await breakEmbeddings(page);
    await page.goto(PATH);

    // After retries are exhausted, we transition to keyword mode (purple
    // dot) rather than the previous "failed → DDG-only" state. The
    // banner now describes keyword routing instead of a DDG fallback.
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'keyword', { timeout: 30_000 });
    await expect(page.locator('#status')).toHaveClass(/keyword/);
    await expect(page.locator('#error-banner')).toHaveClass(/active/);
    await expect(page.locator('#error-banner')).toContainText(/keyword/i);
    await expect(page.locator('#error-retry')).toBeVisible();
    await expect(page.locator('#loading')).not.toHaveClass(/active/);
  });

  test('Enter on a no-keyword-match query routes to DDG when the model failed', async ({ page, isMobile }) => {
    test.skip(isMobile, 'fallback routing logic covered on desktop projects');
    await breakEmbeddings(page);
    await page.goto(PATH);
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'keyword', { timeout: 30_000 });

    const search = page.locator('#search');
    // "decode this string" doesn't strongly match any keyword
    // rule — so it correctly falls through to the DDG default.
    await search.fill('decode this string');

    const navPromise = page.waitForURL(/duckduckgo\.com/, { timeout: 15_000, waitUntil: 'commit' });
    await search.press('Enter');
    await navPromise;
  });

  test('?q=… shows overlay and falls back to DuckDuckGo (html) when model failed', async ({ page }) => {
    await breakEmbeddings(page);
    await freezeRouteTimer(page);
    await page.goto(`${PATH}?q=decode+this+string`);
    await expect(page.locator('#overlay')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('#engine-display')).toHaveText('DuckDuckGo (html)');
  });

  test('Retry button reloads the page', async ({ page }) => {
    // Exhaust the auto-retry path (3 attempts at 500), then succeed on
    // the post-reload fresh init. Confirms Retry actually re-runs init.
    let calls = 0;
    const FAIL_UP_TO = 3;
    await page.route('**/search-embeddings.json*', async (route: Route) => {
      calls += 1;
      if (calls <= FAIL_UP_TO) return route.fulfill({ status: 500, body: 'transient' });
      return route.continue();
    });

    await page.goto(PATH);
    await expect(page.locator('#error-retry')).toBeVisible({ timeout: 30_000 });

    // Click retry (which calls location.reload internally) and wait for
    // a fresh request to /search-embeddings.json.
    await Promise.all([
      page.waitForLoadState('load'),
      page.locator('#error-retry').click(),
    ]);

    // Second load: model should now reach ready.
    await waitForModelReady(page);
    await expect(page.locator('#error-banner')).not.toHaveClass(/active/);
    expect(calls).toBeGreaterThan(FAIL_UP_TO);
  });
});

// ───────────────────────────────────────────────────────────────────────
// Browser registration / OpenSearch / setup page
// ───────────────────────────────────────────────────────────────────────
test.describe('search router — browser registration', () => {
  test('index.html advertises an OpenSearch description', async ({ page }) => {
    await page.goto(PATH);
    const link = page.locator('link[rel="search"][type="application/opensearchdescription+xml"]');
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAttribute('href', '/opensearch.xml');
    await expect(link).toHaveAttribute('title', /divid3/i);
  });

  test('opensearch.xml is reachable and well-formed', async ({ page, request }) => {
    const resp = await request.get('/opensearch.xml');
    expect(resp.ok(), `status ${resp.status()}`).toBeTruthy();
    const ct = resp.headers()['content-type'] || '';
    // Most static servers serve as text/xml or application/xml; either is fine.
    expect(ct).toMatch(/xml/i);
    const xml = await resp.text();
    expect(xml).toMatch(/<OpenSearchDescription/);
    expect(xml).toMatch(/<ShortName>divid3<\/ShortName>/);
    // Required Url with template containing {searchTerms}.
    expect(xml).toMatch(/template="[^"]*\{searchTerms\}[^"]*"/);
    // No accidental remote tracking endpoints in the description.
    expect(xml).not.toMatch(/google-analytics|facebook|doubleclick/i);
  });

  test('setup.html exposes the search URL and a working Copy button', async ({ page, browserName }) => {
    // The Playwright builds of WebKit and Firefox don't expose the
    // clipboard permissions as grantable: WebKit rejects
    // `clipboard-write`, Firefox rejects `clipboard-read`. Real
    // browsers prompt the user the first time anyway, so the headless
    // test wouldn't be representative either way. Chromium is the
    // only one where we can fully exercise the Copy button.
    test.skip(browserName !== 'chromium', 'clipboard permissions are Chromium-only in Playwright');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/setup.html');

    const url = page.locator('#search-url');
    await expect(url).toContainText('https://divid3.com/?q=%s');

    await page.locator('#copy-url').click();
    await expect(page.locator('#copy-url')).toHaveAttribute('data-state', 'copied');
    await expect(page.locator('#copy-url')).toHaveText(/copied/i);

    // At least one platform card should be open after the UA detector runs.
    await expect(page.locator('details.platform-card[open]')).toHaveCount(1);
  });

  test('homepage footer links to the setup page', async ({ page }) => {
    await page.goto(PATH);
    const link = page.locator('.footer-links a', { hasText: /set as default/i });
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAttribute('href', '/setup.html');
  });

  test('Chrome Android landing on / does not auto-submit a demo query', async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      baseURL,
      userAgent:
        'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    });
    const page = await context.newPage();
    try {
      await page.goto(PATH);
      await waitForModelReady(page);

      const url = new URL(page.url());
      expect(url.searchParams.has('q')).toBe(false);
      await expect(page.locator('#search')).toHaveValue('');
      await expect(page.locator('#overlay')).not.toHaveClass(/active/);
    } finally {
      await context.close();
    }
  });
});

// ───────────────────────────────────────────────────────────────────────
// Model load retry (transient failures recover automatically)
// ───────────────────────────────────────────────────────────────────────
test.describe('search router — transient retries', () => {
  test('a single transient 503 on embeddings is retried and recovers', async ({ page }) => {
    let calls = 0;
    await page.route('**/search-embeddings.json*', async (route: Route) => {
      calls += 1;
      if (calls === 1) return route.fulfill({ status: 503, body: 'transient' });
      return route.continue();
    });
    await page.goto(PATH);
    // Even though the first fetch failed, the retry path takes over and
    // the model still ends up ready — no manual Retry click needed.
    await waitForModelReady(page);
    expect(calls).toBeGreaterThanOrEqual(2);
    await expect(page.locator('#error-banner')).not.toHaveClass(/active/);
  });

  test('a deterministic 404 is NOT retried (would burn data plan)', async ({ page }) => {
    let calls = 0;
    await page.route('**/search-embeddings.json*', async (route: Route) => {
      calls += 1;
      return route.fulfill({ status: 404, body: 'not found' });
    });
    await page.goto(PATH);
    // After deterministic failure (no retries) we transition straight to
    // keyword mode. Same end-state as 5xx exhaust + retry, just faster.
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'keyword', { timeout: 30_000 });
    // Exactly one fetch attempt — no retry storm on a hard miss.
    expect(calls).toBe(1);
  });
});

// ───────────────────────────────────────────────────────────────────────
// Keyboard shortcuts overlay
//
// The single-letter shortcuts (`?`, `/`, `t`) are deliberately *not*
// honored while the search input has focus — otherwise typing a query
// containing any of those characters would silently fire the shortcut
// (the long-standing "typing a query randomly turns the page light"
// bug). Each test below blurs the input first so that we exercise the
// document-level handler, not the user-typing path.
// ───────────────────────────────────────────────────────────────────────
test.describe('search router — keyboard shortcuts', () => {
  /** Move focus off `#search` so document-level shortcuts fire. */
  async function blurSearch(page: Page) {
    await page.locator('#search').evaluate(el => (el as HTMLElement).blur());
  }

  test('? key opens and closes the shortcuts overlay', async ({ page }) => {
    await page.goto(PATH);
    await waitForModelReady(page);
    await blurSearch(page);

    await page.keyboard.press('?');
    await expect(page.locator('#shortcuts-overlay')).toHaveClass(/active/);

    await page.keyboard.press('Escape');
    await expect(page.locator('#shortcuts-overlay')).not.toHaveClass(/active/);
  });

  test('/ key focuses the search input from elsewhere on the page', async ({ page }) => {
    await page.goto(PATH);
    await waitForModelReady(page);
    await blurSearch(page);
    await expect(page.locator('#search')).not.toBeFocused();

    await page.keyboard.press('/');
    await expect(page.locator('#search')).toBeFocused();
    // The `/` should NOT have been inserted as a character — the
    // document handler ran preventDefault.
    await expect(page.locator('#search')).toHaveValue('');
  });

  test('T key toggles the theme (adds .light or .dark)', async ({ page }) => {
    await page.goto(PATH);
    await waitForModelReady(page);
    await blurSearch(page);

    const before = await page.evaluate(() => document.documentElement.className);
    await page.keyboard.press('t');
    const after = await page.evaluate(() => document.documentElement.className);
    expect(after).not.toBe(before);
  });
});

// ───────────────────────────────────────────────────────────────────────
// Smart paste: strip protocol from pasted URLs
// ───────────────────────────────────────────────────────────────────────
test.describe('search router — smart paste', () => {
  // Firefox refuses to honor the `clipboardData` field on a manually
  // constructed `ClipboardEvent` (security policy: scripts can't synthesize
  // a paste), so our synthetic dispatch can't actually carry text into the
  // page on Gecko. Real ⌘V / Ctrl-V paste works fine in Firefox; only the
  // synthetic test below is unrunnable. The handler itself is shared code
  // exercised on Chromium + WebKit + mobile-safari.
  test.skip(({ browserName }) => browserName === 'firefox',
    "Firefox doesn't expose clipboardData on synthetic ClipboardEvents");

  test('pasting "https://bing.com" strips the protocol', async ({ page }) => {
    await page.goto(PATH);
    await waitForModelReady(page);

    await page.locator('#search').evaluate(el => {
      const dt = new DataTransfer();
      dt.setData('text/plain', 'https://bing.com');
      el.dispatchEvent(new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      }));
    });

    await expect(page.locator('#search')).toHaveValue('bing.com');
    await expect(page.locator('body')).toHaveAttribute('data-engine', 'direct');
  });

  test('pasting a regular search query is not modified', async ({ page }) => {
    await page.goto(PATH);
    await waitForModelReady(page);

    await page.locator('#search').click();
    await page.locator('#search').fill('how to make pizza');

    await expect(page.locator('#search')).toHaveValue('how to make pizza');
  });
});

// ───────────────────────────────────────────────────────────────────────
// Theme toggle
// ───────────────────────────────────────────────────────────────────────
test.describe('search router — theme toggle', () => {
  test('theme toggle button is present and clickable', async ({ page }) => {
    await page.goto(PATH);
    await waitForModelReady(page);

    const btn = page.locator('#theme-toggle');
    await expect(btn).toBeVisible();
    await expect(btn).toHaveAttribute('aria-label', /toggle dark mode/i);

    const before = await page.evaluate(() => document.documentElement.className);
    await btn.click();
    const after = await page.evaluate(() => document.documentElement.className);
    expect(after).not.toBe(before);
  });
});

// ───────────────────────────────────────────────────────────────────────
// Click-to-route: clicking the engine hint instantly routes
// ───────────────────────────────────────────────────────────────────────
test.describe('search router — click-to-route', () => {
  test('clicking the engine hint navigates immediately', async ({ page }) => {
    await page.goto(PATH);
    await waitForModelReady(page);

    const search = page.locator('#search');
    await search.fill('!yt lofi');
    await expect(page.locator('body')).toHaveAttribute('data-engine', 'youtube:youtube');

    const navPromise = page.waitForURL(/youtube\.com/, { timeout: 15_000, waitUntil: 'commit' });
    await page.locator('#hint').click();
    await navPromise;
  });

  test('clicking hint on a semantic query routes to the hinted engine', async ({ page, isMobile }) => {
    test.skip(isMobile, 'mobile shows no hint for semantic queries (live inference is desktop-only)');

    await page.goto(PATH);
    await waitForModelReady(page);

    const search = page.locator('#search');
    await search.fill('how to fix a flat tire');
    await expect(page.locator('body')).toHaveAttribute('data-engine', /.+/, { timeout: 10_000 });

    // Clicking the hint should navigate — we just assert we leave the page.
    const navPromise = page.waitForURL(url => {
      const host = new URL(url.toString()).hostname;
      return host !== 'localhost';
    }, { timeout: 15_000, waitUntil: 'commit' });
    await page.locator('#hint').click();
    await navPromise;
  });

  test('clicking a score chip OVERRIDES the model and routes there', async ({ page, isMobile }) => {
    test.skip(isMobile, 'mobile shows no scores during typing (live inference is desktop-only)');

    await page.goto(PATH);
    await waitForModelReady(page);

    const search = page.locator('#search');
    await search.fill('lofi beats');
    // Whatever the model picked, we assert the override sends the user
    // to Bing Images — that proves the chip click ignored the model's
    // decision rather than coincidentally agreeing with it.
    await expect(page.locator('#scores .score-row[data-engine="images"]')).toBeVisible({ timeout: 5_000 });
    const modelPick = await page.locator('body').getAttribute('data-engine');
    expect(modelPick).not.toBe('images');

    const navPromise = page.waitForURL(/bing\.com\/images/, { timeout: 15_000, waitUntil: 'commit' });
    await page.locator('#scores .score-row[data-engine="images"]').click();
    await navPromise;
    expect(new URL(page.url()).hostname).toMatch(/bing\.com$/);
  });

  test('every score chip is keyboard-activatable as a real <button>', async ({ page, isMobile }) => {
    test.skip(isMobile, 'mobile shows no scores during typing (live inference is desktop-only)');

    await page.goto(PATH);
    await waitForModelReady(page);

    await page.locator('#search').fill('lofi beats');
    await expect(page.locator('#scores .score-row').first()).toBeVisible({ timeout: 5_000 });

    // Real <button> elements: focusable, have an accessible name, and
    // expose role=button to assistive tech without an explicit role.
    const tags = await page.$$eval('#scores .score-row', rows =>
      rows.map(r => r.tagName.toLowerCase()),
    );
    expect(tags.every(t => t === 'button')).toBe(true);

    const labels = await page.$$eval('#scores .score-row', rows =>
      rows.map(r => r.getAttribute('aria-label') ?? ''),
    );
    expect(labels.every(l => /Route to .+ \(\d+% match\)/.test(l))).toBe(true);
  });

  test('keyboard Enter on a focused score chip overrides the route', async ({ page, isMobile }) => {
    test.skip(isMobile, 'mobile shows no scores during typing (live inference is desktop-only)');

    await page.goto(PATH);
    await waitForModelReady(page);

    await page.locator('#search').fill('lofi beats');
    await expect(page.locator('#scores .score-row[data-engine="ddg"]')).toBeVisible({ timeout: 5_000 });

    const navPromise = page.waitForURL(/duckduckgo\.com/, { timeout: 15_000, waitUntil: 'commit' });
    // `.focus()` then space is more deterministic than tabbing through
    // the document because some engines focus the URL bar instead.
    await page.locator('#scores .score-row[data-engine="ddg"]').focus();
    await page.keyboard.press('Enter');
    await navPromise;
  });
});

// ───────────────────────────────────────────────────────────────────────
// Cache reliability (the real iOS pain point)
// ───────────────────────────────────────────────────────────────────────
test.describe('search router — cache reliability', () => {
  test('reloading the page reuses the cached model (no re-download of model_quantized.onnx)', async ({ page, context }) => {
    // First load: model is fetched.
    await page.goto(PATH);
    await waitForModelReady(page);

    // Reload via a fresh page on the same context (which keeps Cache
    // Storage + IndexedDB for the same origin). Track whether the
    // ~22 MB ONNX hits the network on the second load.
    const second = await context.newPage();
    let modelHits = 0;
    second.on('request', r => {
      if (r.url().endsWith('model_quantized.onnx')) modelHits += 1;
    });
    await second.goto(PATH);
    await expect(second.locator('#status')).toHaveAttribute('data-state', 'ready', { timeout: MODEL_TIMEOUT });
    // We don't assert modelHits === 0 because the served-from-cache
    // request might still register; we just assert it stays small.
    expect(modelHits).toBeLessThanOrEqual(1);
  });
});

// ───────────────────────────────────────────────────────────────────────
// Keyword-only routing mode (the low-memory / model-disabled fallback)
//
// Activated by:
//   - `?lite=1` URL parameter (explicit user opt-in / deep link)
//   - Crash-loop guard (≥ 2 unfinished cold loads in a row)
//   - Model load failure after retries
//
// via deterministic keyword rules (~ 100 phrase patterns across 8
// engines, weighted by specificity), with DDG as the no-match fallback.
//
// The status dot turns purple to signal the mode visually. Bangs and
// direct URL detection still work — they were always rule-based.
// ───────────────────────────────────────────────────────────────────────
test.describe('search router — keyword mode (low-memory fallback)', () => {
  /**
   * Boot the page in keyword mode and wait for it to settle. We use the
   * `?lite=1` URL param as the canonical activation path; the per-engine
   * routing assertions don't care WHY we ended up in keyword mode, only
   * that the routing works deterministically once we're there.
   */
  async function bootKeywordMode(page: Page) {
    await page.goto(`${PATH}?lite=1`);
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'keyword', {
      timeout: 10_000,
    });
  }

  test('?lite=1 URL parameter activates keyword mode (purple dot, no model load)', async ({ page }) => {
    // Track whether the embeddings JSON was requested. In keyword mode
    // we should skip both the embeddings fetch AND the ONNX download.
    let embeddingsHits = 0;
    let modelHits = 0;
    await page.route('**/search-embeddings.json*', (route: Route) => {
      embeddingsHits += 1;
      return route.continue();
    });
    await page.route('**/model_quantized.onnx', (route: Route) => {
      modelHits += 1;
      return route.continue();
    });

    await bootKeywordMode(page);

    await expect(page.locator('#status')).toHaveClass(/keyword/);
    // Loading overlay never came up.
    await expect(page.locator('#loading')).not.toHaveClass(/active/);
    // Footer becomes visible after init resolves.
    await expect(page.locator('.footer-links')).toHaveClass(/visible/);

    // Give any stray fetch a moment to surface.
    await page.waitForTimeout(500);
    expect(embeddingsHits, 'embeddings.json should not be fetched in keyword mode').toBe(0);
    expect(modelHits, 'ONNX model should not be downloaded in keyword mode').toBe(0);
  });

  // ── Per-engine routing table ─────────────────────────────────────
  //
  // For each engine we pick a query that should match the keyword
  // rules deterministically and assert performRoute (Enter) goes there.
  // These assertions are stable: keyword classification is pure regex,
  // no model nondeterminism, no thresholds to drift past.
  const cases: { query: string; engine: string; host: RegExp; qFragment: string }[] = [
    { query: 'lofi beats',                    engine: 'youtube',     host: /(^|\.)youtube\.com$/,      qFragment: 'lofi' },
    { query: 'opinions on react server components', engine: 'x',     host: /^apnews\.com$/,           qFragment: 'react' },
    { query: 'breaking news in chicago',      engine: 'x',           host: /^apnews\.com$/,           qFragment: 'chicago' },
    { query: 'best wireless headphones',      engine: 'ddg',         host: /(^|\.)duckduckgo\.com$/,  qFragment: 'wireless' },
    { query: 'pictures of golden retrievers', engine: 'images',      host: /(^|\.)bing\.com$/,         qFragment: 'golden' },
    { query: 'itinerary for a weekend in lisbon', engine: 'ai',      host: /^search\.brave\.com$/,    qFragment: 'lisbon' },
    { query: 'coffee shops near me',          engine: 'maps',        host: /^www\.openstreetmap\.org$/, qFragment: 'coffee' },
    { query: 'image of saturn',               engine: 'images',      host: /(^|\.)bing\.com$/,         qFragment: 'saturn' },
    { query: 'explain quantum mechanics',     engine: 'ai',          host: /^search\.brave\.com$/,    qFragment: 'quantum' },
    { query: 'trending on x',                 engine: 'x',           host: /^apnews\.com$/,           qFragment: 'trending' },
    { query: 'buy vintage camera lens',       engine: 'ebay',        host: /(^|\.)ebay\.com$/,         qFragment: 'vintage' },
    { query: 'deals on air fryers',           engine: 'ebay',        host: /(^|\.)ebay\.com$/,         qFragment: 'fryers' },
  ];

  for (const c of cases) {
    test(`keyword routing: "${c.query}" → ${c.engine}`, async ({ page, isMobile }) => {
      // Same rationale as the parametrized bang tests: mobile-safari adds
      // a click step that compounds with third-party destination flake. The
      // keyword classifier is platform-agnostic; desktop coverage is enough.
      test.skip(isMobile, 'keyword routing logic covered on desktop projects');
      await stubDestinations(page);
      await bootKeywordMode(page);

      const search = page.locator('#search');
      await search.fill(c.query);

      const navPromise = page.waitForURL(url => {
        return c.host.test(new URL(url.toString()).hostname);
      }, { timeout: 15_000, waitUntil: 'commit' });
      await search.press('Enter');
      await navPromise;
      // Make sure the user's query actually rode along on the redirect.
      expect(decodeURIComponent(page.url())).toMatch(new RegExp(c.qFragment, 'i'));
    });
  }

  test('keyword routing: a query with no matching keywords falls through to DDG', async ({ page, isMobile }) => {
    test.skip(isMobile, 'keyword routing logic covered on desktop projects');
    await bootKeywordMode(page);

    const search = page.locator('#search');
    // No bang, no domain, and no rule keyword — should land on DDG.
    await search.fill('current population of japan');
    const navPromise = page.waitForURL(/duckduckgo\.com/, { timeout: 15_000, waitUntil: 'commit' });
    await search.press('Enter');
    await navPromise;
  });

  test('keyword routing: bangs still take precedence (rule-based, untouched by mode)', async ({ page, isMobile }) => {
    test.skip(isMobile, 'keyword routing logic covered on desktop projects');
    await bootKeywordMode(page);

    const search = page.locator('#search');
    // We use "!yt cake recipe" — without the bang "cake recipe" matches
    // no keyword and would land on DDG, but with the bang it must go to
    // YouTube. That makes it unambiguous that the bang is what's driving
    // the engine selection (not coincident keyword matching).
    await search.fill('!yt cake recipe');
    await expect(page.locator('body')).toHaveAttribute('data-engine', 'youtube:youtube');

    const navPromise = page.waitForURL(/youtube\.com/, { timeout: 15_000, waitUntil: 'commit' });
    await search.press('Enter');
    await navPromise;
  });

  test('keyword routing: direct URL detection still works (rule-based)', async ({ page }) => {
    await bootKeywordMode(page);

    const search = page.locator('#search');
    await search.fill('bing.com');
    await expect(page.locator('body')).toHaveAttribute('data-engine', 'direct');
    await expect(page.locator('#hint')).toHaveText('Direct Link');
  });

  test('keyword routing: ?q= URL parameter shows overlay and routes via keywords', async ({ page }) => {
    // The `?q=` path runs through performRoute → classify,
    // which respects keywordMode the same way Enter does. So a
    // ?q=lofi+beats&lite=1 visit should show the overlay with YouTube
    // selected, without ever loading the model.
    let modelHits = 0;
    await page.route('**/model_quantized.onnx', (route: Route) => {
      modelHits += 1;
      return route.continue();
    });

    await freezeRouteTimer(page);
    await page.goto(`${PATH}?q=lofi+beats&lite=1`);
    await expect(page.locator('#overlay')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#engine-display')).toHaveText('YouTube');
    await expect(page.locator('#override-engines .override-btn.selected')).toHaveAttribute('data-engine', 'youtube');
    expect(modelHits, 'model should not have been fetched').toBe(0);
  });

  test('keyword routing: model-load failure also activates keyword mode', async ({ page, isMobile }) => {
    test.skip(isMobile, 'keyword routing logic covered on desktop projects');
    // Break the embeddings fetch — initModel will fail after retries
    // and flip to keywordMode automatically (without needing ?lite=1).
    await stubDestinations(page);
    await page.route('**/search-embeddings.json*', (route: Route) => {
      route.fulfill({ status: 500, body: 'simulated failure' });
    });

    await page.goto(PATH);

    await expect(page.locator('#status')).toHaveAttribute('data-state', 'keyword', {
      timeout: 30_000,
    });
    await expect(page.locator('#status')).toHaveClass(/keyword/);

    // Routing should still work via keywords even though the model
    // never loaded. Pick a query with a strong keyword signal.
    const search = page.locator('#search');
    await search.fill('trending on x');
    const navPromise = page.waitForURL(/^https:\/\/apnews\.com\/search\?q=trending/, { timeout: 15_000, waitUntil: 'commit' });
    await search.press('Enter');
    await navPromise;
  });

  test('keyword routing: case insensitive matching', async ({ page, isMobile }) => {
    test.skip(isMobile, 'keyword routing logic covered on desktop projects');
    await bootKeywordMode(page);

    const search = page.locator('#search');
    // SHOUTING shouldn't break the rules.
    await search.fill('LOFI BEATS');
    const navPromise = page.waitForURL(/youtube\.com/, { timeout: 15_000, waitUntil: 'commit' });
    await search.press('Enter');
    await navPromise;
  });

  test('keyword routing: word boundaries — "decode" does NOT match a future "code" rule', async ({ page, isMobile }) => {
    test.skip(isMobile, 'keyword routing logic covered on desktop projects');
    // Defensive test against future regressions. If a contributor adds
    // a bare 'code' keyword to any engine's rules, queries containing
    // "decode" / "encoded" would silently misroute. Word-boundary
    // matching is what prevents that — assert it stays correct.
    await bootKeywordMode(page);

    const search = page.locator('#search');
    await search.fill('decode this string');
    const navPromise = page.waitForURL(/duckduckgo\.com/, { timeout: 15_000, waitUntil: 'commit' });
    await search.press('Enter');
    await navPromise;
  });
});

// ───────────────────────────────────────────────────────────────────────
// Arrow-key destination selection
//
// Desktop: while typing, ↑/↓ move a highlighted selection through the
// ranked score rows; the hint mirrors the selection and Enter routes to
// it (overriding the model). Esc reverts to the model's pick. The same
// arrows also drive the override buttons on the routing overlay.
// ───────────────────────────────────────────────────────────────────────
test.describe('search router — arrow-key destination selection', () => {
  test('ArrowDown selects the runner-up and the hint follows', async ({ page, isMobile }) => {
    test.skip(isMobile, 'live scores during typing are desktop-only');

    await page.goto(PATH);
    await waitForModelReady(page);

    const search = page.locator('#search');
    await search.fill('lofi beats');
    await expect(page.locator('#scores')).toHaveClass(/active/);
    const modelPick = await page.locator('body').getAttribute('data-engine');

    await search.press('ArrowDown');

    // Exactly one row is highlighted, and it's NOT the model's pick
    // (the selection starts from the pick, so the first ↓ lands on
    // the runner-up).
    await expect(page.locator('#scores .score-row.kbd-selected')).toHaveCount(1);
    const selected = await page
      .locator('#scores .score-row.kbd-selected')
      .getAttribute('data-engine');
    expect(selected).not.toBe(modelPick);

    // Hint and body accent mirror the selection.
    await expect(page.locator('body')).toHaveAttribute('data-engine', selected!);
    const label = await page
      .locator(`#scores .score-row[data-engine="${selected}"] .score-label`)
      .textContent();
    await expect(page.locator('#hint')).toHaveText(label!.trim());
  });

  test('ArrowUp moves back; selection wraps around the list', async ({ page, isMobile }) => {
    test.skip(isMobile, 'live scores during typing are desktop-only');

    await page.goto(PATH);
    await waitForModelReady(page);

    const search = page.locator('#search');
    await search.fill('lofi beats');
    await expect(page.locator('#scores')).toHaveClass(/active/);

    await search.press('ArrowDown');
    await search.press('ArrowDown');
    const second = await page
      .locator('#scores .score-row.kbd-selected')
      .getAttribute('data-engine');

    await search.press('ArrowUp');
    const backToFirst = await page
      .locator('#scores .score-row.kbd-selected')
      .getAttribute('data-engine');
    expect(backToFirst).not.toBe(second);

    // Wrap test: ↑ from the top row lands on the LAST row.
    await search.press('ArrowUp'); // back on the model's pick (top row)
    await search.press('ArrowUp'); // wraps to the bottom
    const last = await page.locator('#scores .score-row').last().getAttribute('data-engine');
    await expect(page.locator('#scores .score-row.kbd-selected')).toHaveAttribute(
      'data-engine', last!,
    );
  });

  test('Enter routes to the arrow-key selection, overriding the model', async ({ page, isMobile }) => {
    test.skip(isMobile, 'live scores during typing are desktop-only');

    await page.goto(PATH);
    await waitForModelReady(page);

    const search = page.locator('#search');
    await search.fill('lofi beats');
    await expect(
      page.locator('#scores .score-row[data-engine="images"]'),
    ).toBeVisible({ timeout: 5_000 });
    const modelPick = await page.locator('body').getAttribute('data-engine');
    expect(modelPick).not.toBe('images');

    // Walk the selection down until Bing Images is highlighted — proves
    // Enter follows the SELECTION, not the model's decision.
    const rowCount = await page.locator('#scores .score-row').count();
    for (let i = 0; i < rowCount; i++) {
      await search.press('ArrowDown');
      const sel = await page
        .locator('#scores .score-row.kbd-selected')
        .getAttribute('data-engine');
      if (sel === 'images') break;
    }
    await expect(page.locator('#scores .score-row.kbd-selected')).toHaveAttribute(
      'data-engine', 'images',
    );

    const navPromise = page.waitForURL(/bing\.com\/images/, {
      timeout: 15_000, waitUntil: 'commit',
    });
    await search.press('Enter');
    await navPromise;
  });

  test('Escape reverts an active selection to the model pick', async ({ page, isMobile }) => {
    test.skip(isMobile, 'live scores during typing are desktop-only');

    await page.goto(PATH);
    await waitForModelReady(page);

    const search = page.locator('#search');
    await search.fill('lofi beats');
    await expect(page.locator('#scores')).toHaveClass(/active/);
    const modelPick = await page.locator('body').getAttribute('data-engine');

    await search.press('ArrowDown');
    await expect(page.locator('body')).not.toHaveAttribute('data-engine', modelPick!);

    await search.press('Escape');
    await expect(page.locator('#scores .score-row.kbd-selected')).toHaveCount(0);
    await expect(page.locator('body')).toHaveAttribute('data-engine', modelPick!, {
      timeout: 10_000,
    });
  });

  test('typing more resets the selection (no stale override on Enter)', async ({ page, isMobile }) => {
    test.skip(isMobile, 'live scores during typing are desktop-only');

    await page.goto(PATH);
    await waitForModelReady(page);

    const search = page.locator('#search');
    await search.fill('lofi beats');
    await expect(page.locator('#scores')).toHaveClass(/active/);
    await search.press('ArrowDown');
    await expect(page.locator('#scores .score-row.kbd-selected')).toHaveCount(1);

    // New keystrokes → fresh classification → the panel re-renders and
    // the old selection (made against a stale ranking) is dropped.
    await search.pressSequentially(' chill mix');
    await expect(page.locator('#scores .score-row.kbd-selected')).toHaveCount(0, {
      timeout: 10_000,
    });
  });

  test('arrow keys keep native caret behavior when no scores are showing', async ({ page, isMobile }) => {
    test.skip(isMobile, 'desktop-only — mobile never shows the scores panel while typing');

    await page.goto(PATH);
    await waitForModelReady(page);

    const search = page.locator('#search');
    // Bang queries classify via rules → scores: [] → panel hidden.
    await search.fill('!yt cats');
    await expect(page.locator('#scores')).not.toHaveClass(/active/);

    // ArrowUp in a text input natively moves the caret to position 0.
    // If we preventDefault'ed it wrongly, the caret would stay at the end.
    await search.press('ArrowUp');
    const caret = await search.evaluate(el => (el as HTMLInputElement).selectionStart);
    expect(caret).toBe(0);
  });

  test('routing overlay: arrows move the override selection, Enter confirms', async ({ page, isMobile }) => {
    test.skip(isMobile, 'hardware-key navigation of the overlay is a desktop affordance');
    await freezeRouteTimer(page);
    await page.goto(`${PATH}?q=lofi+beats`);
    await expect(page.locator('#overlay')).toBeVisible({ timeout: MODEL_TIMEOUT });

    const initialKey = await page
      .locator('#override-engines .override-btn.selected')
      .getAttribute('data-engine');

    await page.keyboard.press('ArrowDown');
    await expect(page.locator('#override-engines .override-btn.selected')).toHaveCount(1);
    const moved = await page
      .locator('#override-engines .override-btn.selected')
      .getAttribute('data-engine');
    expect(moved).not.toBe(initialKey);

    // The big engine-name display follows the selection.
    const movedLabel = await page
      .locator(`#override-engines .override-btn[data-engine="${moved}"] .override-label`)
      .textContent();
    await expect(page.locator('#engine-display')).toHaveText(movedLabel!.trim());

    // Enter routes to the SELECTED engine, leaving localhost.
    const navPromise = page.waitForURL(url => {
      const host = new URL(url.toString()).hostname;
      return host !== 'localhost';
    }, { timeout: 15_000, waitUntil: 'commit' });
    await page.keyboard.press('Enter');
    await navPromise;
  });
});

// ───────────────────────────────────────────────────────────────────────
// Destinations: a picker per route, saved in localStorage
// ───────────────────────────────────────────────────────────────────────
test.describe('destinations picker', () => {
  /** Answer the picked sites with a stub page: several need sign-in or
   *  block headless browsers, and we only care about the URL we built. */
  async function stubSites(page: Page) {
    await page.route(/^https:\/\/(chatgpt\.com|claude\.ai|bsky\.app|www\.openstreetmap\.org|www\.perplexity\.ai)\//, (route: Route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>stub</title>' }));
  }

  /** Wait for search-config.json to load (it fills in the picker). */
  async function waitForPicker(page: Page) {
    await expect(page.locator('#dest-pick')).not.toHaveAttribute('hidden', /.*/, { timeout: MODEL_TIMEOUT });
  }

  const stored = (page: Page) => page.evaluate(() => localStorage.getItem('divid3-destinations'));

  test('lists every route with its default picked, and stores nothing', async ({ page }) => {
    await page.goto(PATH);
    await waitForPicker(page);
    await page.locator('#dest-pick').click();
    await expect(page.locator('#dest-dialog')).toBeVisible();
    const defaults: Record<string, string> = {
      ai: 'brave', x: 'apnews', ddg: 'ddglite', maps: 'osm', images: 'bing', youtube: 'youtube', ebay: 'ebay',
    };
    for (const [route, id] of Object.entries(defaults)) {
      await expect(page.locator(`.dest-section[data-route="${route}"] input:checked`)).toHaveValue(id);
    }
    await expect(page.locator('#dest-reset')).toBeDisabled();
    expect(await stored(page)).toBeNull();
    await expect(page.locator('#dest-pick')).not.toHaveAttribute('data-custom', /.*/);
  });

  test('picks persist across reloads and drive their routes', async ({ page, isMobile }) => {
    test.skip(isMobile, 'mobile Enter shows the overlay; overlay routing is covered below');
    await stubSites(page);
    await page.goto(PATH);
    await waitForPicker(page);

    // `D` opens the panel, but not while typing in the search box.
    await page.locator('#search').press('d');
    await expect(page.locator('#dest-dialog')).toBeHidden();
    await page.locator('#search').fill('');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    // `D` opens the panel, but never while typing in the search box.
    await page.locator('#search').press('d');
    await expect(page.locator('#dest-dialog')).toBeHidden();
    await page.locator('#search').fill('');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('d');
    await expect(page.locator('#dest-dialog')).toBeVisible();
    await page.getByRole('radio', { name: 'ChatGPT' }).check();
    await page.getByRole('radio', { name: 'Apple Maps' }).check();
    await expect(page.locator('.dest-section[data-route="ai"] .dest-current')).toHaveText('ChatGPT');
    await expect(page.locator('.dest-section[data-route="ai"] .dest-note')).toContainText('!chatgpt');
    await page.locator('#dest-dialog .dest-done').click();
    await expect(page.locator('#dest-dialog')).toBeHidden();
    expect(JSON.parse((await stored(page))!)).toEqual({ ai: 'chatgpt', maps: 'apple' });
    await expect(page.locator('#dest-pick')).toHaveAttribute('data-custom', '2');

    await page.reload();
    await waitForPicker(page);
    const search = page.locator('#search');
    await search.fill('!m coffee in lisbon');
    await expect(page.locator('#hint')).toHaveText('Apple Maps');
    await search.fill('!ai why is the sky blue');
    await expect(page.locator('body')).toHaveAttribute('data-engine', 'ai');
    await expect(page.locator('#hint')).toHaveText('ChatGPT');
    // The category ("AI · ChatGPT") is drawn from data-category.
    await expect(page.locator('#hint')).toHaveAttribute('data-category', 'AI');
    const nav = page.waitForURL(url => {
      const u = new URL(url.toString());
      return u.hostname === 'chatgpt.com' && (u.searchParams.get('q') ?? '').includes('sky');
    }, { timeout: 15_000, waitUntil: 'commit' });
    await search.press('Enter');
    await nav;
  });

  test('reset clears every pick and the stored value', async ({ page }) => {
    await page.addInitScript(() =>
      localStorage.setItem('divid3-destinations', JSON.stringify({ ai: 'grok', x: 'bluesky' })));
    await page.goto(PATH);
    await waitForPicker(page);
    await expect(page.locator('#dest-pick')).toHaveAttribute('data-custom', '2');
    await page.locator('#dest-pick').click();
    await expect(page.locator('.dest-section[data-route="x"] input:checked')).toHaveValue('bluesky');
    await page.locator('#dest-reset').click();
    await expect(page.locator('.dest-section[data-route="x"] input:checked')).toHaveValue('apnews');
    await expect(page.locator('.dest-section[data-route="ai"] input:checked')).toHaveValue('brave');
    expect(await stored(page)).toBeNull();
  });

  test('picking every default again leaves storage empty', async ({ page }) => {
    await page.addInitScript(() =>
      localStorage.setItem('divid3-destinations', JSON.stringify({ images: 'google' })));
    await page.goto(PATH);
    await waitForPicker(page);
    await page.locator('#dest-pick').click();
    await page.getByRole('radio', { name: 'Bing Images' }).check();
    expect(await stored(page)).toBeNull();
  });

  test('stored picks that are now defaults or removed sites are dropped on load', async ({ page }) => {
    await page.addInitScript(() => {
      if (!sessionStorage.getItem('seeded')) {
        sessionStorage.setItem('seeded', '1');
        localStorage.setItem('divid3-destinations',
          JSON.stringify({ ai: 'brave', ddg: 'kagi', maps: 'apple' }));
      }
    });
    await page.goto(PATH);
    await waitForPicker(page);
    expect(JSON.parse((await stored(page))!)).toEqual({ maps: 'apple' });
    await expect(page.locator('#dest-pick')).toHaveAttribute('data-custom', '1');
  });

  test('unknown or malformed stored picks fall back to the defaults', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('divid3-destinations',
      JSON.stringify({ ai: 'constructor', x: 42, nope: 'x', ['__proto__']: { ai: 'grok' } })));
    await page.goto(PATH);
    await waitForPicker(page);
    await expect(page.locator('#dest-pick')).not.toHaveAttribute('data-custom', /.*/);
    await page.locator('#search').fill('!ai test');
    await expect(page.locator('#hint')).toHaveText('Brave Ask');
  });

  test('brand bangs reach their site whatever the pick', async ({ page, isMobile }) => {
    test.skip(isMobile, 'mobile Enter shows the overlay; overlay routing is covered below');
    await stubSites(page);
    await page.addInitScript(() =>
      localStorage.setItem('divid3-destinations', JSON.stringify({ ai: 'perplexity' })));
    await page.goto(PATH);
    await waitForPicker(page);
    const search = page.locator('#search');
    await search.fill('!claude draft a haiku');
    await expect(page.locator('body')).toHaveAttribute('data-engine', 'ai:claude');
    await expect(page.locator('#hint')).toHaveText('Claude');
    await expect(page.locator('#hint')).toHaveAttribute('data-category', 'AI');
    const nav = page.waitForURL(url => {
      const u = new URL(url.toString());
      return u.hostname === 'claude.ai' && u.pathname === '/new'
        && (u.searchParams.get('q') ?? '') === 'draft a haiku';
    }, { timeout: 15_000, waitUntil: 'commit' });
    await search.press('Enter');
    await nav;
    expect(JSON.parse((await page.evaluate(() => localStorage.getItem('divid3-destinations')))!))
      .toEqual({ ai: 'perplexity' });
  });

  test('?q= overlay shows the picks, and can change them in place', async ({ page }) => {
    // A short phone screen: the overlay scrolls instead of squeezing the
    // query line to nothing.
    await page.setViewportSize({ width: 375, height: 600 });
    await stubSites(page);
    await page.addInitScript(() =>
      localStorage.setItem('divid3-destinations', JSON.stringify({ ai: 'perplexity' })));
    await freezeRouteTimer(page);
    await page.goto(`${PATH}?q=explain+how+a+heat+pump+works`);
    await expect(page.locator('#overlay')).toBeVisible({ timeout: MODEL_TIMEOUT });
    await expect(page.locator('#query-display')).toBeVisible();
    const aiBtn = page.locator('#override-engines .override-btn[data-engine="ai"] .override-label');
    await expect(aiBtn).toHaveText('Perplexity');
    await expect(page.locator('#override-engines .override-btn[data-engine="ai"] .override-cat')).toHaveText('AI');
    await expect(page.locator('#override-engines .override-btn[data-engine="maps"] .override-cat')).toHaveText('Maps');
    // Per-site engines never crowd the overlay.
    await expect(page.locator('#override-engines .override-btn[data-engine*=":"]')).toHaveCount(0);

    await page.locator('#overlay-settings').click();
    await expect(page.locator('#dest-dialog')).toBeVisible();
    await page.getByRole('radio', { name: 'Claude' }).check();
    await page.keyboard.press('Escape');
    await expect(page.locator('#dest-dialog')).toBeHidden();
    // Esc closed the panel, not the overlay.
    await expect(page.locator('#overlay')).toBeVisible();
    await expect(aiBtn).toHaveText('Claude');
  });

  test('changing picks relabels the live hint and score rows in place', async ({ page, isMobile }) => {
    test.skip(isMobile, 'live hint and score rows are desktop-only');
    await page.goto(PATH);
    await waitForModelReady(page);
    await page.locator('#search').fill('explain how a heat pump works');
    await expect(page.locator('#hint')).toHaveAttribute('data-category', 'AI', { timeout: 15_000 });
    await expect(page.locator('#hint')).toHaveText('Brave Ask');

    // Two picks in quick succession: neither may be lost to the
    // single-flight inference guard.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('d');
    await page.getByRole('radio', { name: 'ChatGPT' }).check();
    await page.getByRole('radio', { name: 'Perplexity' }).check();
    await page.keyboard.press('Escape');

    await expect(page.locator('#hint')).toHaveText('Perplexity');
    await expect(page.locator('#hint')).toHaveAttribute('data-category', 'AI');
    await expect(page.locator('#scores .score-row[data-engine="ai"] .score-label')).toHaveText('Perplexity');
    await expect(page.locator('#scores .score-row[data-engine="ai"]')).toHaveAttribute('aria-label', /^Route to AI: Perplexity \(\d+% match\)$/);
  });

  test('a site bang keeps a different picked destination on the overlay', async ({ page }) => {
    await page.addInitScript(() =>
      localStorage.setItem('divid3-destinations', JSON.stringify({ youtube: 'vimeo' })));
    await freezeRouteTimer(page);
    await page.goto(`${PATH}?q=!yt+cats`);
    await expect(page.locator('#overlay')).toBeVisible({ timeout: MODEL_TIMEOUT });
    await expect(page.locator('#override-engines .override-btn.selected')).toHaveAttribute('data-engine', 'youtube:youtube');
    // Vimeo is the Video pick, not a duplicate of YouTube: it stays.
    await expect(page.locator('#override-engines .override-btn[data-engine="youtube"] .override-label')).toHaveText('Vimeo');
  });

  test('without a config there is no picker to open, anywhere', async ({ page }) => {
    await page.route('**/search-config.json*', (route: Route) => route.fulfill({ status: 404, body: 'nope' }));
    await freezeRouteTimer(page);
    await page.goto(`${PATH}?q=hello+world`);
    await expect(page.locator('#overlay')).toBeVisible({ timeout: MODEL_TIMEOUT });
    await expect(page.locator('#overlay-settings')).toBeHidden();
    await expect(page.locator('#dest-pick')).toBeHidden();
  });
});
