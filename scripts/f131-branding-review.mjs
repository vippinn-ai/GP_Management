// Run only against the isolated combined F13.1/F17/F18 local fixture.
import { expect } from "@playwright/test";
import { scenario, button, data, browser } from "./f17-harness.mjs";

const stored = {
  name: "Break Perfect Gaming Lounge",
  address: "H2/17, test address",
  primaryPhone: "+91 7011287542",
  secondaryPhone: "+91 9354898048",
  logoText: "BP"
};
try {
  await scenario("Changing a footer preserves existing venue contact fields", async page => {
    await button(page, "Settings").click();
    await page.getByRole("radio", { name: "Ocean" }).check();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "ocean");
    await page.getByLabel("Receipt Footer", {exact: true}).fill("Test footer");
    await button(page, "Save Business Details").click();
    await expect.poll(async () => (await data(page)).businessProfile.receiptFooter).toBe("Test footer");
    expect((await data(page)).businessProfile).toMatchObject(stored);
  }, "admin", 768, state => Object.assign(state.businessProfile, stored));
} finally {
  await browser.close();
}
