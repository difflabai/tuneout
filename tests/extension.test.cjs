const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { chromium, firefox } = require('playwright');

// Keep browser profiles, extension storage and network traffic local to the test.
// Load the real manifest, background, popup and content scripts with fixture RSS.
const settingsFixture = 'https://www.youtube.com/__settings_fixture';
function fixtureExtension(dir, engine) {
  const extension = path.join(dir, 'extension');
  fs.cpSync(path.join(__dirname, '../extension'), extension, { recursive: true });
  const background = path.join(extension, 'background.js');
  fs.writeFileSync(background, `
    globalThis.fetch = async (url) => {
      if (url === 'https://api.openai.com/v1/chat/completions') {
        return Response.json({ choices: [{ message: { content: 'Sample summary' } }] });
      }
      return new Response('<rss><item><title>Local news</title><link>https://example.org/story</link></item></rss>');
    };
  ` + fs.readFileSync(background, 'utf8'));
  // Playwright cannot navigate to moz-extension URLs. Run the unmodified popup
  // script with real add-on storage on a dedicated copy of its HTML instead.
  if (engine === firefox) {
    const file = path.join(extension, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(file));
    manifest.content_scripts.push({
      matches: [settingsFixture], js: ['popup.js'], run_at: 'document_start',
    });
    fs.writeFileSync(file, JSON.stringify(manifest));
  }
  return extension;
}

// Playwright's Firefox launcher has no load-extension flag. Use its fresh
// browser's WebDriver BiDi endpoint to install the temporary add-on.
async function installFirefoxExtension(port, extension) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/session`);
  const signal = AbortSignal.timeout(30000);
  try {
    await once(socket, 'open', { signal });
    async function send(id, method, params) {
      socket.send(JSON.stringify({ id, method, params }));
      const [event] = await once(socket, 'message', { signal });
      const reply = JSON.parse(event.data);
      assert.equal(reply.type, 'success', reply.message);
    }
    await send(1, 'session.new', { capabilities: {} });
    await send(2, 'webExtension.install', { extensionData: { type: 'path', path: extension } });
  } finally {
    socket.close();
  }
}

async function launch(engine, dir, extension) {
  const options = { timeout: 90000, headless: true, proxy: { server: 'http://127.0.0.1:1' } };
  const profile = path.join(dir, 'profile');
  if (engine === chromium) {
    return chromium.launchPersistentContext(profile, {
      ...options,
      channel: 'chromium',
      executablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
  }
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  const context = await firefox.launchPersistentContext(profile, {
    ...options,
    args: [`--remote-debugging-port=${port}`],
  });
  try {
    await installFirefoxExtension(port, extension);
    return context;
  } catch (error) {
    await context.close();
    throw error;
  }
}

for (const engine of [chromium, firefox]) {
  test(`${engine.name()} feed interception`, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuneout-test-'));
    let context;
    t.after(async () => {
      await context?.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const extension = fixtureExtension(dir, engine);
    context = await launch(engine, dir, extension);
    t.diagnostic(context.browser().version());
    context.setDefaultTimeout(30000);
    await context.route(/^https?:/, route => route.fulfill({
      contentType: 'text/html',
      headers: { 'Content-Security-Policy': "script-src 'self'" },
      body: '<!doctype html><body style="overflow: auto">Fixture page</body>',
    }));
    const page = await context.newPage();
    const overlay = page.locator('#tuneout-overlay');
    const push = url => page.evaluate(url => history.pushState({}, '', url), url);
    const replace = url => page.evaluate(url => history.replaceState({}, '', url), url);

    async function expectFeed() {
      await overlay.locator('.tuneout-item').first().waitFor();
      assert.equal(await overlay.count(), 1);
      assert.equal(await overlay.locator('.tuneout-item-title').textContent(), 'Local news');
      assert.equal(await page.evaluate(() => getComputedStyle(document.body).overflow), 'hidden');
    }
    async function expectPage() {
      await overlay.waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(() => getComputedStyle(document.body).overflow), 'auto');
    }

    await t.test('post or video to feed and back without a DOM mutation', async () => {
      for (const [host, post, feed] of [
        ['x.com', '/test/status/1', '/home'],
        ['twitter.com', '/messages', '/i/trending'],
        ['www.youtube.com', '/watch?v=1', '/'],
        ['www.reddit.com', '/r/example/comments/1', '/r/all/'],
      ]) {
        await page.goto(`https://${host}${post}`);
        await expectPage();
        await push(feed);
        await expectFeed();
        await page.goBack();
        await expectPage();
        await page.goForward();
        await expectFeed();
        await replace(post);
        await expectPage();
      }
    });

    await t.test('direct load, dismissal, same route and rapid navigation', async () => {
      await page.goto('https://x.com/home');
      await expectFeed();
      await overlay.locator('#tuneout-intent').fill('Read a message');
      await overlay.locator('#tuneout-intent').press('Enter');
      await overlay.locator('.tuneout-intent-go').click();
      await replace('/home?tab=1');
      await expectPage();
      await page.evaluate(() => {
        for (const url of ['/messages', '/home', '/messages', '/home']) history.pushState({}, '', url);
      });
      await expectFeed();
      page.once('dialog', dialog => dialog.accept());
      await overlay.locator('#tuneout-proceed').click();
      await expectPage();
    });

    await t.test('popup disables and re-enables interception and enables a fixture summary', async () => {
      await page.goto('https://www.youtube.com/');
      await expectFeed();
      const popup = await context.newPage();
      if (engine === firefox) {
        await popup.route(settingsFixture, route => route.fulfill({
          contentType: 'text/html',
          body: fs.readFileSync(path.join(extension, 'popup.html'), 'utf8')
            .replace('<script src="popup.js"></script>', ''),
        }));
        await popup.goto(settingsFixture);
      } else {
        const worker = context.serviceWorkers()[0];
        await popup.goto(new URL('popup.html', worker.url()).href);
      }
      await popup.locator('#stat-total').filter({ hasText: /^[1-9]/ }).waitFor();
      const toggle = popup.locator('#toggle-youtube');
      await popup.locator('.site-toggle').filter({ has: toggle }).locator('.toggle-slider').click();
      assert.equal(await toggle.isChecked(), false);
      await expectPage();
      await push('/watch?v=2');
      await push('/feed/subscriptions');
      await expectPage();
      await popup.selectOption('#llm-provider', 'openai');
      await popup.fill('#llm-api-key', 'test-only');
      await popup.locator('#api-status.connected').waitFor();
      await popup.locator('label[for=toggle-youtube]').first().click();
      await expectFeed();
      await overlay.getByText('Sample summary').waitFor();
      await popup.selectOption('#llm-provider', 'anthropic');
      assert.equal(await popup.inputValue('#llm-api-key'), '');
      await popup.selectOption('#llm-provider', 'openai');
      assert.equal(await popup.inputValue('#llm-api-key'), 'test-only');
      await popup.fill('#llm-api-key', '');
      await popup.locator('#api-status:not(.connected)').waitFor();
      await push('/watch?v=3');
      await push('/');
      await expectFeed();
      await overlay.locator('.tuneout-no-summary').waitFor();
    });
  });
}
