import { test, expect, type Page } from '@playwright/test';

const send = async (page: Page, text: string) => {
  const input = page.getByRole('textbox', { name: 'Message', exact: true });
  await input.fill(text);
  await input.press('Enter');
};
const myAlias = async (page: Page) =>
  (await page.locator('.prompt-user').textContent())!.trim();

test('two separate browsers chat through the drift server with server-issued aliases', async ({ browser, request }) => {
  expect((await request.get('/api/health')).ok()).toBe(true);
  // Separate contexts share nothing locally, so delivery must go through the server.
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  await a.goto('./');
  await b.goto('./');
  await expect(a.locator('.status-bar')).toContainText('live · server');
  const aliasA = await myAlias(a);
  const aliasB = await myAlias(b);
  expect(aliasA).toMatch(/^anon-[0-9a-f]{4}$/);
  expect(aliasA).not.toBe(aliasB);
  await expect(a.locator('.live-badge')).toContainText('live');

  const text = `server relay ${Date.now()}`;
  await send(a, text);
  const delivered = b.getByRole('log').locator('.message').filter({ hasText: text });
  await expect(delivered).toContainText(aliasA);

  // A newcomer receives the room's recent history from the server.
  const c = await (await browser.newContext()).newPage();
  await c.goto('./');
  await expect(c.getByRole('log')).toContainText(text);
});
