import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { LegacySttMigrationNotice } from "./LegacySttMigrationNotice";

const legacy = "bigbud:stt:v2";
const dismissal = "bigbud:stt-migration-dismissed:v1";
afterEach(() => {
  vi.restoreAllMocks();
  for (const key of [legacy, dismissal, "other-fixture"]) localStorage.removeItem(key);
});
it("keeps malformed legacy data until confirmed and only deletes the legacy record", async () => {
  localStorage.setItem(legacy, "malformed");
  localStorage.setItem("other-fixture", "unrelated");
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  const view = await render(<LegacySttMigrationNotice />);
  await view.getByRole("button", { name: "Keep stored data" }).click();
  const remove = view.getByRole("button", { name: "Remove old record" });
  await remove.click();
  expect(localStorage.getItem(legacy)).toBe("malformed");
  await remove.click();
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(localStorage.getItem(legacy)).toBeNull();
  expect(localStorage.getItem("other-fixture")).toBe("unrelated");
});
