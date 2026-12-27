// Run against a fresh production build with locally installed Chrome.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

for (const file of ['ferrari.glb', 'ferrari_ao.png']) {
  assert(!existsSync('dist/assets/models/' + file), 'Unexpected release asset: ' + file);
}
const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } });
const base = server.resolvedUrls.local[0];
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] });
  for (const mode of ['mobile', 'lesson', 'mock']) {
    const mobile = mode === 'mobile';
    const page = await browser.newPage(mobile ? {
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    } : {});
    page.setDefaultTimeout(90000);
    const errors = [];
    const requests = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => requests.push(new URL(request.url()).pathname));
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    if (mobile) {
      await page.locator('#mobile-signs').click();
      await page.locator('#quiz-a button').first().waitFor();
      assert.equal(await page.locator('#quiz-a button').count(), 4);
      await page.locator('#quiz-a button:not([data-right])').first().click();
      assert.match(await page.locator('#quiz-message').innerText(), /^Correct answer: /);
      assert.equal(await page.locator('#quiz-a button:enabled').count(), 0);
      await page.keyboard.press('Space');
      await page.getByText('Road signs · 2 of 10', { exact: true }).waitFor();
    } else {
      await page.locator('#start:enabled').click();
      const begin = mode === 'lesson' ? page.getByRole('button', { name: /Try Moving off/i }) : page.locator('[data-act="mock"]');
      await begin.click();
      if (mode === 'mock') {
        await page.getByText('Eyesight check', { exact: true }).waitFor();
        assert.ok(await page.locator('#quiz-a button').count() > 1);
        await page.locator('#quiz-close').click();
      } else {
        await page.locator('#test-count').waitFor();
        await page.locator('#guide button.next').waitFor();
        const steps = await page.locator('#guide button[data-k]').count();
        for (let i = 0; i < steps; i++) await page.keyboard.press('Enter');
        await page.locator('#guide [data-g="go"]:enabled').click();
        await page.locator('#guide [data-g="x"]').click();
        await page.locator('#speedo.learner #speed-dial .needle').waitFor({ state: 'attached' });
        assert.equal(await page.locator('.instrument .needle').count(), 2);
        assert.equal(await page.locator('#speed-unit').innerText(), 'mph');
        const dash = await page.locator('.dash').boundingBox();
        const map = await page.locator('#minimap').boundingBox();
        assert.ok(map.x + map.width < dash.x, 'Map covers the instruments');
        const middle = page.viewportSize().width / 2;
        assert.ok(map.x + map.width < middle && dash.x > middle, 'Keep the road clear between map and gauges');
        assert.ok((await page.locator('#lesson').boundingBox()).x > middle, 'Instructor covers the road');
        await page.locator('#camera-view').selectOption('3');
        assert.equal(await page.locator('#hud').getAttribute('data-view'), 'seat');
        await page.keyboard.press('v');
        assert.equal(await page.locator('#camera-view').inputValue(), '0');
        assert.equal(await page.locator('#hud').getAttribute('data-view'), 'chase');
        await page.locator('#lesson-stop-btn').dblclick();
        await page.locator('#result').waitFor();
        assert.equal(await page.locator('#res-name').evaluate(el => el === document.activeElement), true);
        await page.locator('#res-next').waitFor({ state: 'attached' });
        await page.locator('#res-menu').click();
        const drive = page.getByRole('heading', { name: 'Choose how to drive' });
        await drive.waitFor();
        await page.locator('[data-act="freedrive"]').click();
        const cameraView = page.getByLabel('Camera', { exact: true });
        await cameraView.waitFor();
        for (const view of ['0', '1', '2']) {
          await cameraView.selectOption(view);
          for (const id of ['#mirror-l', '#mirror', '#mirror-r']) await page.locator(id).waitFor();
          const leftMirror = await page.locator('#mirror-l').boundingBox();
          const rightMirror = await page.locator('#mirror-r').boundingBox();
          const width = page.viewportSize().width;
          assert.ok(leftMirror.x >= 0 && leftMirror.x + leftMirror.width < width / 2);
          assert.ok(rightMirror.x > width / 2 && rightMirror.x + rightMirror.width <= width);
        }
        await cameraView.selectOption('3');
        assert.equal(await page.locator('#hud').getAttribute('data-view'), 'seat');
        await page.locator('#settings-btn').click();
        await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor(); // the Settings button opens the Settings view (main.js hud.onSettings)
        await page.locator('#tab-settings').click();
        await page.locator('#plate-in').fill('!');
        await page.locator('#plate-in').press('Enter');
        await page.locator('.plate-error').waitFor();
        await page.locator('#name-in').fill('Alex');
        await page.locator('#name-in').press('Enter');
        await page.getByText('Name saved.', { exact: true }).waitFor();
        await page.locator('#tab-profile').click();
        await page.locator('#menu-panel .stats').waitFor();
        await page.keyboard.press('ArrowRight');
        assert.equal(await page.locator('#name-in').inputValue(), 'Alex');
        for (const id of ['practice', 'guides', 'about']) {
          await page.locator('#tab-' + id).click();
          assert.equal(await page.locator('#launcher-body').getAttribute('aria-labelledby'), 'tab-' + id);
        }
        await page.locator('.launch-resume').click();
        await page.locator('#speedo.learner').waitFor();
        await page.keyboard.press('Tab');
        await drive.waitFor();
        await page.keyboard.press('Escape');
        await page.locator('#settings-btn').waitFor();
      }
    }
    assert.equal(requests.filter((p) => p.endsWith('/city/region.bin')).length, mobile ? 0 : 1);
    assert(!requests.some((p) => p.includes('/models/ferrari')));
    assert.deepEqual(errors, []);
    console.log(mode + ' passed');
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
