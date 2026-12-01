import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// Pages in one browser context share BroadcastChannel, like two tabs.
const send = async (page: Page, text: string) => {
  const input = page.getByRole('textbox', { name: 'Message', exact: true });
  await input.fill(text);
  await input.press('Enter');
};
const roomId = async (page: Page) =>
  (await page.locator('.room-welcome').textContent())!.match(/rooms\/([0-9a-f-]{36})/)![1];

test('tabs share live rooms: invite links, two-way messages, presence and leave', async ({ context }) => {
  const a = await context.newPage();
  await a.goto('./');
  await expect(a.locator('.status-bar')).toContainText('live · tabs');

  // Create a room in tab A and join it from tab B with the invite link.
  await a.getByRole('button', { name: 'Open command palette' }).click();
  await a.getByRole('button', { name: '+ new room generate a UUID' }).click();
  await a.getByRole('textbox', { name: 'Conversation topic' }).fill('Live test');
  await a.getByRole('button', { name: 'Create room', exact: true }).click();
  await expect(a.getByRole('heading', { name: 'Live test', exact: true })).toBeVisible();
  await send(a, 'history before you arrived');
  const id = await roomId(a);

  const b = await context.newPage();
  await b.goto(`./#room=${id}`);
  await expect(b.getByRole('heading', { name: 'Live test', exact: true })).toBeVisible();
  await expect(b.getByRole('log')).toContainText('history before you arrived');
  await expect(a.locator('.live-badge')).toHaveText('● 1 live');
  await expect(b.locator('.live-badge')).toHaveText('● 1 live');

  await send(b, 'hi from tab B');
  await expect(a.getByRole('log')).toContainText('hi from tab B');
  await send(a, 'hi back from tab A');
  await expect(b.getByRole('log')).toContainText('hi back from tab A');

  // A room ID that nobody has open is reported, not invented.
  await b.goto('./#room=00000000-0000-4000-8000-000000000000');
  await expect(b.getByText('No one has that room open right now', { exact: false })).toBeVisible();

  expect(
    (await new AxeBuilder({ page: a }).withTags(['wcag2a', 'wcag2aa']).analyze()).violations,
  ).toEqual([]);
  await b.close();
  await expect(a.locator('.live-badge')).toHaveCount(0);
});

test('scripted replies stay quiet while a real person is in the room', async ({ context }) => {
  const a = await context.newPage();
  const b = await context.newPage();
  await a.goto('./');
  await b.goto('./');
  await expect(a.locator('.live-badge')).toHaveText('● 1 live');
  await send(a, 'is anyone real here?');
  await expect(b.getByRole('log')).toContainText('is anyone real here?');
  await a.waitForTimeout(1600); // longer than the scripted reply delay
  await expect(a.getByRole('log')).not.toContainText('Glad you wandered in');
  await b.close();
  await expect(a.locator('.live-badge')).toHaveCount(0);
  await send(a, 'and now?');
  // Alone again: one of the scripted fixture replies answers.
  await expect(a.getByRole('log').locator('.message').last()).toContainText(
    /Glad you wandered in|I like that thought|Sometimes a small conversation/,
  );
});
