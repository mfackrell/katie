import { expect, test, type Page } from '../playwright-shim';

export {};

const route = '/milestone-3-tic-tac-toe';

test.describe('Milestone 3 tic-tac-toe', () => {
  test('default two-player flow and terminal locking', async ({ page }: { page: Page }) => {
    await page.goto(route);

    await expect(page.locator('#board')).toBeVisible();
    await expect(page.locator('#new-game')).toBeVisible();
    await expect(page.locator('#status')).toHaveText("X's turn");

    await page.locator('[data-cell="0"]').click();
    await expect(page.locator('[data-cell="0"]')).toHaveText('X');
    await expect(page.locator('#status')).toHaveText("O's turn");

    await page.locator('[data-cell="0"]').click();
    await expect(page.locator('#status')).toHaveText("O's turn");

    await page.locator('[data-cell="1"]').click();
    await page.locator('[data-cell="3"]').click();
    await page.locator('[data-cell="2"]').click();
    await page.locator('[data-cell="6"]').click();

    await expect(page.locator('#status')).toHaveText('X wins');

    await page.locator('[data-cell="4"]').click();
    await expect(page.locator('[data-cell="4"]')).toHaveText('');
    await expect(page.locator('#status')).toHaveText('X wins');

    await page.locator('#new-game').click();
    await expect(page.locator('#status')).toHaveText("X's turn");
    await expect(page.locator('[data-cell="0"]')).toHaveText('');
  });

  test('supports AI mode with deterministic responses and reset safety', async ({ page }: { page: Page }) => {
    await page.goto(route);

    await page.locator('#mode-vs-ai').click();
    await page.locator('#new-game').click();

    await page.locator('[data-cell="0"]').click();
    await expect(page.locator('[data-cell="0"]')).toHaveText('X');
    await expect(page.locator('[data-cell="4"]')).toHaveText('O');
    await expect(page.locator('#status')).toHaveText("X's turn");

    await page.locator('[data-cell="4"]').click();
    await expect(page.locator('[data-cell="4"]')).toHaveText('O');

    await page.locator('[data-cell="1"]').click();
    await page.locator('#new-game').click();

    await expect(page.locator('#status')).toHaveText("X's turn");
    await expect(page.locator('[data-cell="0"]')).toHaveText('');
    await expect(page.locator('[data-cell="1"]')).toHaveText('');
    await expect(page.locator('[data-cell="4"]')).toHaveText('');

    await page.locator('#mode-two-player').click();
    await expect(page.locator('#status')).toHaveText("X's turn");
  });

  test('resets on reload', async ({ page }: { page: Page }) => {
    await page.goto(route);
    await page.locator('[data-cell="0"]').click();
    await page.reload();

    await expect(page.locator('#status')).toHaveText("X's turn");
    await expect(page.locator('[data-cell="0"]')).toHaveText('');
  });
});
