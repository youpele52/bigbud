import { describe, expect, it } from "vitest";
import { Headers } from "effect/unstable/http";
import { Option } from "effect";
import {
  isEligibleBrowserUploadPeer,
  isEligibleTransferPeer,
  isLoopbackAddress,
  makeBrowserUploadPeerAuthority,
  makeTransferPeerAuthority,
} from "./wsTransferPeerAuthority.ts";

const facts = (headers: Headers.Headers = Headers.empty) => ({
  mode: "desktop",
  remoteAddress: Option.some("127.0.0.1"),
  headers,
  remoteClientRouter: false,
});

describe("transfer peer authority", () => {
  it("recognizes loopback addresses and denies missing or non-loopback peers", () => {
    expect(isLoopbackAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("::1")).toBe(true);
    expect(isLoopbackAddress("192.168.1.5")).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);
    expect(isEligibleTransferPeer(facts())).toBe(true);
    expect(isEligibleTransferPeer({ ...facts(), mode: "web" })).toBe(false);
    expect(isEligibleTransferPeer({ ...facts(), remoteAddress: Option.none() })).toBe(false);
    expect(isEligibleTransferPeer({ ...facts(), remoteClientRouter: true })).toBe(false);
  });

  it("allows browser upload authority only on direct loopback web or desktop routes", () => {
    expect(isEligibleBrowserUploadPeer({ ...facts(), mode: "web" })).toBe(true);
    expect(isEligibleBrowserUploadPeer(facts())).toBe(true);
    expect(isEligibleBrowserUploadPeer({ ...facts(), mode: "remote" })).toBe(false);
    expect(isEligibleBrowserUploadPeer({ ...facts(), remoteClientRouter: true })).toBe(false);
    expect(
      isEligibleBrowserUploadPeer({
        ...facts(Headers.fromInput({ "x-forwarded-for": "127.0.0.1" })),
        mode: "web",
      }),
    ).toBe(false);
    const authority = makeBrowserUploadPeerAuthority();
    expect(
      authority.authorizeHeaders(Headers.empty, { ...facts(), mode: "web" })[
        "x-bigbud-browser-upload-authority"
      ],
    ).toBeDefined();
  });

  it("rejects forwarding headers and removes forged private capabilities", () => {
    for (const name of [
      "Forwarded",
      "X-Forwarded-For",
      "X-Forwarded-Host",
      "X-Forwarded-Proto",
      "X-Real-IP",
      "Tailscale-User-Login",
    ]) {
      const headers = Headers.fromInput({ [name]: "forged" });
      expect(isEligibleTransferPeer(facts(headers))).toBe(false);
    }
    const authority = makeTransferPeerAuthority();
    const forged = Headers.fromInput({ "x-bigbud-transfer-peer-authority": "forged" });
    expect(
      authority.authorizeHeaders(forged, { ...facts(), mode: "web" })[
        "x-bigbud-transfer-peer-authority"
      ],
    ).toBeUndefined();
    expect(
      authority.authorizeHeaders(forged, facts())["x-bigbud-transfer-peer-authority"],
    ).not.toBe("forged");
  });
});
