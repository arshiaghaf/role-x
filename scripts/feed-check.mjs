/** Cold-feed QA: native XHR + host-rendered identities, isolated from real X/accounts. */
import assert from 'node:assert/strict';
import { chromiumOptions, evidenceDirectory } from './browser-fixture.mjs';
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const runtimeDir=resolve(root,process.env.X_ROLE_BUILD_DIR||'dist');
const evidence = await evidenceDirectory('feed');
const endpoint = 'https://x.com/i/api/graphql/synthetic-cold-feed/HomeTimeline';

const modern = (handle, bio) => ({ __typename: 'User', core: { screen_name: handle, name: handle.replaceAll('_', ' ') }, ...(bio === undefined ? {} : { profile_bio: { description: bio } }) });
const legacy = (handle, bio) => ({ __typename: 'User', legacy: { screen_name: handle, name: handle.replaceAll('_', ' '), ...(bio === undefined ? {} : { description: bio }) } });
const tweet = (id, user, quote) => ({ __typename: 'Tweet', rest_id: id, core: { user_results: { result: user } }, legacy: { full_text: 'Synthetic post. Engineer at @Google is post text, never author-bio evidence.' }, ...(quote ? { quoted_status_result: { result: quote } } : {}) });
const timeline = (tweets, cursor = null) => ({ data: { home: { home_timeline_urt: { instructions: [{ type: 'TimelineAddEntries', entries: [
  ...tweets.map(value => ({ entryId: `tweet-${value.rest_id}`, content: { entryType: 'TimelineTimelineItem', itemContent: { itemType: 'TimelineTweet', tweet_results: { result: value } } } })),
  ...(cursor ? [{ entryId: 'cursor-bottom', content: { entryType: 'TimelineTimelineCursor', cursorType: 'Bottom', value: cursor } }] : []),
] }] } } } });
const firstTweets = [
  tweet('first-modern', modern('cold_modern', 'Engineer at @OpenAI'), tweet('quoted', modern('cold_quoted', 'Researcher at @AnthropicAI'))),
  tweet('first-legacy', legacy('cold_legacy', 'Designer at @Figma')),
  tweet('first-missing', modern('cold_missing')),
];
const payloads = new Map([
  ['prehook', timeline([tweet('prehook', legacy('old_unobserved', 'Engineer at @OpenAI'))])],
  ['first', timeline(firstTweets, 'next')],
  ['next', timeline([tweet('next-modern', modern('cold_next', 'Engineer at @Apple')), tweet('next-legacy', legacy('cold_next2', 'Designer at @Figma')), tweet('next-missing', legacy('next_missing'))])],
  ['repeat', timeline(firstTweets)],
  ['paused', timeline([tweet('paused', modern('paused_author', 'Engineer at @OpenAI'))])],
  ['resumed', timeline([tweet('resumed', modern('paused_author', 'Engineer at @OpenAI'))])],
]);

const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Role-X · synthetic cold feed</title>
<link rel="icon" href="data:,"><link rel="stylesheet" href="/dist/content.css">
<style>body{margin:0;background:#000;color:#e7e9ea;font:15px/1.45 system-ui,sans-serif}header{padding:20px;border-bottom:1px solid #30353b}h1{font-size:18px;margin:0}header p{font-size:12px;color:#a5afb6}main{width:min(680px,100%);margin:auto;border-inline:1px solid #30353b}article{padding:20px;min-height:190px;border-bottom:1px solid #30353b;box-sizing:border-box}a{color:inherit;text-decoration:none}[data-testid="User-Name"]{display:flex;align-items:center;gap:4px;flex-wrap:wrap}.native-name{font-weight:700}.native-handle{color:#a5afb6}blockquote{margin:18px 0 0;border:1px solid #30353b;border-radius:12px;padding:14px}blockquote article{padding:0;min-height:110px;border:0}[data-testid="tweetText"]{margin-top:12px}#sentinel{height:80px;padding:20px;color:#a5afb6;font-size:12px;box-sizing:border-box}</style>
<script>
// This head script is the host. Cache native readers before passive.js exists.
const cachedResponseText = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'responseText').get;
window.feed = { requests: [], completed: [], nativeReads: 0, handshakes: [], pending: false, cursor: null, xhrs: new Map() };
window.addEventListener('x-role:enabled', event => { feed.handshakes.push(JSON.parse(event.detail).enabled); });
feed.user = value => value.core?.user_results?.result;
feed.handle = user => user.core?.screen_name || user.legacy?.screen_name;
feed.identity = user => {
  const handle = feed.handle(user), identity = document.createElement('div'); identity.dataset.testid = 'User-Name';
  const nameWrap = document.createElement('div'), handleWrap = document.createElement('div');
  const name = document.createElement('a'), handleLink = document.createElement('a');
  name.href = handleLink.href = '/' + handle; name.className = 'native-name'; handleLink.className = 'native-handle';
  name.dataset.native = 'name'; handleLink.dataset.native = 'handle';
  name.textContent = user.core?.name || user.legacy?.name || handle; handleLink.textContent = '@' + handle;
  nameWrap.append(name); handleWrap.append(handleLink); identity.append(nameWrap, handleWrap); return identity;
};
feed.renderTweet = (value, parent) => {
  const user = feed.user(value); if (!user) return;
  let article = document.querySelector('[data-feed-id="' + value.rest_id + '"]');
  if (article) return; // Ordinary host deduplication of a repeated cursor page.
  article = document.createElement('article'); article.dataset.testid = 'tweet'; article.dataset.feedId = value.rest_id; article.dataset.owner = feed.handle(user);
  const text = document.createElement('div'); text.dataset.testid = 'tweetText'; text.textContent = value.legacy.full_text;
  article.append(feed.identity(user), text); parent.append(article);
  if (value.quoted_status_result?.result) { const quote = document.createElement('blockquote'); article.append(quote); feed.renderTweet(value.quoted_status_result.result, quote); }
};
feed.render = payload => {
  for (const instruction of payload.data.home.home_timeline_urt.instructions) for (const entry of instruction.entries || []) {
    if (entry.content.cursorType === 'Bottom') feed.cursor = entry.content.value;
    const value = entry.content.itemContent?.tweet_results?.result; if (value) feed.renderTweet(value, document.querySelector('#feed'));
  }
};
feed.loadPage = cursor => new Promise((resolve, reject) => {
  feed.requests.push(cursor); const xhr = new XMLHttpRequest(); feed.xhrs.set(cursor, xhr);
  xhr.open('GET', ${JSON.stringify(endpoint)} + '?cursor=' + encodeURIComponent(cursor));
  xhr.onload = () => { try {
    // Deliberately bypass any later prototype getter wrapper, like a bundled host.
    const text = Reflect.apply(cachedResponseText, xhr, []); feed.nativeReads++;
    feed.render(JSON.parse(text)); feed.completed.push(cursor); resolve();
  } catch (error) { reject(error); } };
  xhr.onerror = () => reject(new Error('Synthetic native XHR failed: ' + cursor)); xhr.send();
});
feed.readAgain = cursor => Reflect.apply(cachedResponseText, feed.xhrs.get(cursor), []);
feed.cachedGetterPredatesPassive = () => cachedResponseText !== Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'responseText').get;
feed.recycleFirst = () => {
  const article = document.querySelector('[data-feed-id="first-modern"]'), identity = article.querySelector('[data-testid="User-Name"]');
  identity.querySelector('[data-native="name"]').textContent = 'Recycled missing author';
  identity.querySelector('[data-native="handle"]').textContent = '@recycle_missing';
  identity.querySelectorAll('a').forEach(link => link.href = '/recycle_missing'); article.dataset.owner = 'recycle_missing';
};
window.addEventListener('DOMContentLoaded', () => {
  // A real scroll brings the normal bottom-cursor sentinel into view.
  new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting) && feed.cursor && !feed.pending) {
    const next = feed.cursor; feed.cursor = null; feed.pending = true;
    feed.loadPage(next).catch(error => console.error(error)).finally(() => { feed.pending = false; });
  } }).observe(document.querySelector('#sentinel'));
});
</script></head><body><header><h1>Role-X · synthetic cold feed</h1><p>Native XHR responses and timeline identities only. Empty initial cache; no profile pages or visible bios.</p></header><main><section id="feed"></section><div id="sentinel">Normal feed cursor sentinel</div></main></body></html>`;

const allowedAsset = /^\/dist\/(?:content\.js|passive\.js|content\.css|companies\/[a-z0-9_-]+\.svg)$/;
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/cold-feed.html') { res.writeHead(200, { 'content-type': 'text/html' }).end(html); return; }
    if (!allowedAsset.test(pathname)) { res.writeHead(404).end(); return; }
    const file = resolve(runtimeDir, pathname.slice(6));
    if (!file.startsWith(runtimeDir + sep)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': mime[extname(file)] }); res.end(await readFile(file));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser, page;
const checks = [], errors = [], unexpected = [], observedRequests = [];
let releaseFirst;
const firstRelease = new Promise(resolve => { releaseFirst = resolve; });
let signalFirst;
const firstStarted = new Promise(resolve => { signalFirst = resolve; });
async function check(name, fn) { await fn(); checks.push(name); console.log(`PASS ${name}`); }
async function eventually(fn) {
  let failure;
  for (let attempt = 0; attempt < 60; attempt++) { try { await fn(); return; } catch (error) { failure = error; await new Promise(resolve => setTimeout(resolve, 50)); } }
  throw failure;
}
const badge = handle => page.locator(`.x-role-badge[data-handle="${handle}"]`);
const cacheHandles = () => page.evaluate(() => (window.__fixtureStore.xRoleCache || []).map(item => item.handle).sort());

try {
  browser = await chromium.launch({ headless: true, ...chromiumOptions, args: ['--disable-background-networking'] });
  const context = await browser.newContext({ viewport: { width: 1100, height: 760 }, colorScheme: 'dark' });
  context.setDefaultTimeout(8000);
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && (url.pathname === '/cold-feed.html' || allowedAsset.test(url.pathname))) return route.continue();
    if (url.origin + url.pathname === endpoint && url.searchParams.size === 1 && payloads.has(url.searchParams.get('cursor'))) {
      const cursor = url.searchParams.get('cursor'); observedRequests.push(cursor);
      if (cursor === 'first') { signalFirst(); await firstRelease; }
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': origin, 'cache-control': 'no-store' }, body: JSON.stringify(payloads.get(cursor)) });
    }
    unexpected.push(url.href); return route.abort();
  });
  await context.addInitScript(({ origin }) => {
    const state = { xRoleCache: [], xRoleSettings: { consentGranted:true,enabled: true, showRole: true } };
    const listeners = new Set(), clone = value => value === undefined ? undefined : structuredClone(value);
    window.__fixtureStore = state;
    window.chrome = { runtime: { getURL: path => origin + '/dist/' + path }, storage: {
      local: {
        async get(keys) { if (keys == null) return clone(state); return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, clone(state[key])])); },
        async set(values) { const changes = {}; for (const [key, value] of Object.entries(values)) { changes[key] = { oldValue: clone(state[key]), newValue: clone(value) }; state[key] = clone(value); } listeners.forEach(listener => listener(changes, 'local')); },
      }, onChanged: { addListener: listener => listeners.add(listener), removeListener: listener => listeners.delete(listener) },
    } };
  }, { origin });
  page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) errors.push(message.text()); });
  await page.goto(origin + '/cold-feed.html');
  await check('cold fixture starts with empty cache, no profile descriptions and no badges', async () => {
    assert.match(await page.title(), /synthetic cold feed/);
    assert.deepEqual(await cacheHandles(), []);
    assert.equal(await page.locator('[data-testid="UserDescription"], .x-role-badge').count(), 0);
  });
  await page.evaluate(() => feed.loadPage('prehook'));
  await page.addScriptTag({ url: origin + '/dist/passive.js' });
  await check('host cached the native XHR reader before passive installation', async () => {
    assert.equal(await page.evaluate(() => feed.cachedGetterPredatesPassive()), true);
    assert.deepEqual(await page.evaluate(() => feed.completed), ['prehook']);
  });
  await page.evaluate(() => { void feed.loadPage('first'); });
  await Promise.race([firstStarted, new Promise((_, reject) => setTimeout(() => reject(new Error('Initial native XHR did not start')), 8000))]);
  await check('initial native XHR is pending before the enabled handshake', async () => {
    assert.deepEqual(await page.evaluate(() => feed.handshakes), []);
    assert.deepEqual(await cacheHandles(), []);
    assert.deepEqual(await page.evaluate(() => feed.completed), ['prehook']);
  });
  await page.addScriptTag({ url: origin + '/dist/content.js' });
  await page.waitForFunction(() => feed.handshakes.includes(true));
  releaseFirst();
  await check('completion after preferences loads modern, legacy and quoted authors from cold XHR', async () => {
    await page.waitForFunction(() => feed.completed.includes('first'));
    await eventually(async () => {
      for (const handle of ['cold_modern', 'cold_legacy', 'cold_quoted']) assert.equal(await badge(handle).count(), 1, handle);
    });
    assert.match(await badge('cold_modern').innerText(), /Engineer/);
    assert.match(await badge('cold_legacy').innerText(), /Designer/);
    assert.match(await badge('cold_quoted').innerText(), /Researcher/);
    assert.equal(await badge('cold_missing').count(), 0);
    assert.equal(await badge('old_unobserved').count(), 0);
    assert.equal(await page.locator('[data-testid="UserDescription"]').count(), 0);
    await eventually(async () => assert.deepEqual(await cacheHandles(), ['cold_legacy', 'cold_modern', 'cold_quoted']));
  });
  await check('completed pre-hook responses remain unobserved when the host reads them again', async () => {
    await page.evaluate(() => feed.readAgain('prehook'));
    await page.waitForTimeout(200);
    assert.equal(await badge('old_unobserved').count(), 0);
    assert.ok(!(await cacheHandles()).includes('old_unobserved'));
  });
  await check('ordinary scrolling triggers the next cursor XHR and badges new authors', async () => {
    assert.ok(!observedRequests.includes('next'));
    await page.mouse.wheel(0, 2000);
    await page.waitForFunction(() => feed.completed.includes('next'));
    await eventually(async () => {
      assert.equal(await badge('cold_next').count(), 1);
      assert.equal(await badge('cold_next2').count(), 1);
    });
    assert.equal(await badge('next_missing').count(), 0);
    assert.deepEqual(observedRequests.slice(0, 3), ['prehook', 'first', 'next']);
  });
  await check('a repeated cursor and a recycled identity do not duplicate or leak badges', async () => {
    await page.evaluate(() => feed.loadPage('repeat'));
    await page.waitForTimeout(200);
    assert.equal(await badge('cold_modern').count(), 1);
    assert.equal(await badge('cold_legacy').count(), 1);
    await page.evaluate(() => feed.recycleFirst());
    await eventually(async () => assert.equal(await page.locator('[data-feed-id="first-modern"] > [data-testid="User-Name"] .x-role-badge').count(), 0));
    assert.equal(await badge('cold_modern').count(), 0);
    assert.equal(await badge('recycle_missing').count(), 0);
    assert.equal(await badge('cold_quoted').count(), 1);
    assert.equal(await page.locator('a .x-role-badge').count(), 0);
  });
  await page.screenshot({ path: evidence + '/cold-scrolled-feed.png', fullPage: true });
  await check('paused native XHR still renders normally and cannot populate cache after resuming', async () => {
    await page.evaluate(() => chrome.storage.local.set({ xRoleSettings: { ...window.__fixtureStore.xRoleSettings, enabled: false } }));
    await page.waitForFunction(() => feed.handshakes.at(-1) === false);
    await page.evaluate(() => feed.loadPage('paused'));
    assert.equal(await page.locator('[data-feed-id="paused"]').count(), 1);
    assert.equal(await badge('paused_author').count(), 0);
    assert.ok(!(await cacheHandles()).includes('paused_author'));
    await page.evaluate(() => chrome.storage.local.set({ xRoleSettings: { ...window.__fixtureStore.xRoleSettings, enabled: true } }));
    await page.waitForFunction(() => feed.handshakes.at(-1) === true);
    await page.evaluate(() => feed.readAgain('paused'));
    await page.waitForTimeout(250);
    assert.equal(await badge('paused_author').count(), 0);
    assert.ok(!(await cacheHandles()).includes('paused_author'));
  });
  await check('a fresh normal XHR after resuming is captured without a profile visit', async () => {
    await page.evaluate(() => feed.loadPage('resumed'));
    await eventually(async () => assert.equal(await badge('paused_author').count(), 2));
    await eventually(async () => assert.ok((await cacheHandles()).includes('paused_author')));
    assert.equal(await page.locator('[data-testid="UserDescription"]').count(), 0);
    assert.equal(await page.evaluate(() => feed.nativeReads), observedRequests.length);
  });
  await check('only whitelisted local assets and fulfilled synthetic timeline XHRs were requested', async () => {
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
    assert.deepEqual(observedRequests, ['prehook', 'first', 'next', 'repeat', 'paused', 'resumed']);
  });
  await writeFile(evidence + '/result.json', JSON.stringify({ browser: await browser.version(), checks, observedRequests, errors, unexpected, cacheHandles: await cacheHandles(), handshakes: await page.evaluate(() => feed.handshakes), screenshot: 'cold-scrolled-feed.png' }, null, 2));
  console.log(`${checks.length} cold-feed flows passed. Evidence: ${evidence}`);
} catch (error) {
  if (page) {
    await page.screenshot({ path: evidence + '/failure.png', fullPage: true }).catch(() => {});
    await writeFile(evidence + '/failure.json', JSON.stringify(await page.evaluate(() => ({ requests: feed.requests, completed: feed.completed, handshakes: feed.handshakes, store: window.__fixtureStore, badges: [...document.querySelectorAll('.x-role-badge')].map(node => ({ handle: node.dataset.handle, text: node.textContent })) })).catch(() => ({})), null, 2)).catch(() => {});
  }
  throw error;
} finally {
  releaseFirst();
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
