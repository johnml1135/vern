import { expect, test } from "@playwright/test";

test("the harness renders the analysis card", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "bakhanhun" })).toBeVisible();
  const reading = page.getByRole("list", { name: "Reading 1" });
  await expect(reading.getByRole("listitem")).toHaveCount(3);
  await expect(reading).toContainText("house");
});
