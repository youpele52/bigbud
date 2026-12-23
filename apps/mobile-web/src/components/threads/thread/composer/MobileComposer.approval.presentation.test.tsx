import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PendingApprovalCard } from "~/components/chat/composer/PendingApprovalCard";
import { parityApproval } from "../../../../test-fixtures/MobileParityReference.data";
import { MobileComposer } from "./MobileComposer";

const desktop = () =>
  renderToStaticMarkup(
    <PendingApprovalCard
      approval={parityApproval}
      pendingCount={1}
      isResponding={false}
      onRespondToApproval={async () => {}}
    />,
  );
const mobile = () =>
  renderToStaticMarkup(
    <MobileComposer
      value=""
      onChange={() => {}}
      onSend={() => {}}
      pendingApproval={parityApproval}
      onRespondToApproval={() => {}}
    />,
  );

describe("current desktop/mobile approval presentation", () => {
  it("uses the current desktop approval title and explanation", () => {
    const reference = desktop();
    const rendered = mobile();
    expect(reference).toContain("Permission needed");
    expect(reference).toContain("Command approval requested");
    expect(rendered).toContain("Permission needed");
    expect(rendered).toMatch(/<svg[^>]*aria-hidden="true"/);
    expect(rendered).toContain("Command approval requested");
    expect(rendered).toContain("The agent wants to run a command that requires your approval.");
  });
  it("uses the amber pending-request icon", () => {
    expect(desktop()).toContain("text-warning");
    expect(mobile()).toMatch(/<svg[^>]*class="[^"]*text-warning/);
  });
  it("uses the warning surface while preserving mobile decision targets", () => {
    const rendered = mobile();
    expect(rendered).toContain("border-warning/35");
    expect(rendered).toContain("bg-warning/5");
    expect(rendered).toContain("min-h-11");
    expect(rendered).toContain(">Deny</button>");
    expect(rendered).toContain(">Approve</button>");
  });
});
