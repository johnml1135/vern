import { expect, test } from "@playwright/test";

test("the harness renders the analysis card", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "bakhanhun" })).toBeVisible();
  const reading = page.getByRole("list", { name: "Reading 1" });
  await expect(reading.getByRole("listitem")).toHaveCount(3);
  await expect(reading).toContainText("house");
});

test("the guide page renders the sample Guide", async ({ page }) => {
  await page.goto("/?page=guide");
  await expect(page.getByRole("heading", { name: "GDR-7 Plural prefix" })).toBeVisible();
  await expect(page.getByLabel("Interlinear gloss")).toContainText("bakhanhun");
  await expect(page.getByLabel("Query definition")).toContainText("motif query forms");
  await expect(page.locator('[data-ws="ar"]').first()).toHaveAttribute("dir", "rtl");
});
