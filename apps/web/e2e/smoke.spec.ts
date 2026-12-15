import { expect, test } from "@playwright/test";

test("the analysis page shows tabs, the status chip and an entry card on click", async ({
  page,
}) => {
  await page.goto("/?page=analysis");
  await expect(page.getByRole("heading", { name: "membacanya" })).toBeVisible();
  await expect(page.getByText("parsed (2)")).toBeVisible();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await page.getByRole("tab").nth(1).click();
  await expect(page.getByRole("table", { name: "Analysis 2" })).toBeVisible();
  await page.getByRole("article").getByRole("button", { name: /baca/ }).first().click();
  await expect(page.getByRole("region", { name: "Entry baca" })).toBeVisible();
});

test("the analysis page renders the Arabic sample right to left", async ({ page }) => {
  await page.goto("/?page=analysis");
  await page.getByRole("button", { name: "arabic (rtl)" }).click();
  await expect(page.getByRole("table", { name: "Analysis 1" })).toHaveAttribute("dir", "rtl");
});

test("the guide page renders the sample Guide", async ({ page }) => {
  await page.goto("/?page=guide");
  await expect(page.getByRole("heading", { name: "GDR-7 Plural prefix" })).toBeVisible();
  await expect(page.getByLabel("Interlinear gloss")).toContainText("bakhanhun");
  await expect(page.getByLabel("Query definition")).toContainText("motif query forms");
  await expect(page.locator('span[lang="ar"]').first()).toHaveAttribute("dir", "rtl");
});

// Review screenshots, only when VERN_SHOTS names a folder; never committed.
const shots = process.env.VERN_SHOTS;
test("the analysis page screenshots", async ({ page }) => {
  test.skip(!shots, "VERN_SHOTS not set");
  await page.goto("/?page=analysis");
  const nav = page.getByRole("navigation", { name: "Samples" });
  const buttons = nav.getByRole("button");
  const n = await buttons.count();
  for (let i = 0; i < n; i++) {
    await buttons.nth(i).click();
    await page.screenshot({ path: `${shots}/analysis-${i}.png` });
  }
  await buttons.first().click();
  await page.getByRole("article").getByRole("button", { name: /baca/ }).first().click();
  await page.screenshot({ path: `${shots}/analysis-entry.png` });
});
