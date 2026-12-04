import {
  TransferAuthorizationError,
  TransferPeerAuthority,
} from "@bigbud/contracts/transfer/rpc.transferAuthority.ts";
import {
  BrowserUploadAuthorizationError,
  BrowserUploadPeerAuthority,
} from "@bigbud/contracts/transfer/rpc.browserUploadAuthority.ts";
import { Effect, Layer, Option } from "effect";
import { Headers } from "effect/unstable/http";
import { isIP } from "node:net";

const HEADER = "x-bigbud-transfer-peer-authority";
const BROWSER_UPLOAD_HEADER = "x-bigbud-browser-upload-authority";
const FORWARDING_HEADERS = [
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
] as const;

export interface TransferPeerFacts {
  readonly mode: string;
  readonly remoteAddress: Option.Option<string>;
  readonly headers: Headers.Headers;
  readonly remoteClientRouter: boolean;
}

export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const unwrapped =
    address.startsWith("[") && address.endsWith("]") ? address.slice(1, -1) : address;
  if (isIP(unwrapped) === 4) return unwrapped.split(".")[0] === "127";
  return unwrapped === "::1" || /^::ffff:127(?:\.\d{1,3}){3}$/i.test(unwrapped);
}

export function isEligibleTransferPeer(facts: TransferPeerFacts): boolean {
  if (facts.mode !== "desktop" || facts.remoteClientRouter) return false;
  if (!Option.match(facts.remoteAddress, { onNone: () => false, onSome: isLoopbackAddress }))
    return false;
  if (FORWARDING_HEADERS.some((name) => Headers.has(facts.headers, name))) return false;
  return !Object.keys(facts.headers).some((name) =>
    name.toLowerCase().startsWith("tailscale-user-"),
  );
}

export function isEligibleBrowserUploadPeer(facts: TransferPeerFacts): boolean {
  if ((facts.mode !== "desktop" && facts.mode !== "web") || facts.remoteClientRouter) return false;
  if (!Option.match(facts.remoteAddress, { onNone: () => false, onSome: isLoopbackAddress }))
    return false;
  if (FORWARDING_HEADERS.some((name) => Headers.has(facts.headers, name))) return false;
  return !Object.keys(facts.headers).some((name) =>
    name.toLowerCase().startsWith("tailscale-user-"),
  );
}

export function makeTransferPeerAuthority() {
  const capability = crypto.randomUUID();
  const authorizeHeaders = (headers: Headers.Headers, facts: TransferPeerFacts) => {
    const sanitized = Headers.remove(headers, HEADER);
    return isEligibleTransferPeer(facts) ? Headers.set(sanitized, HEADER, capability) : sanitized;
  };
  const layer = Layer.succeed(TransferPeerAuthority, (effect, options) =>
    Option.contains(Headers.get(options.headers, HEADER), capability)
      ? effect
      : Effect.fail(
          new TransferAuthorizationError({
            code: "unauthorized",
            message: "Transfers are available only to an eligible local desktop connection.",
          }),
        ),
  );
  return { authorizeHeaders, layer };
}

export function makeBrowserUploadPeerAuthority() {
  const capability = crypto.randomUUID();
  const authorizeHeaders = (headers: Headers.Headers, facts: TransferPeerFacts) => {
    const sanitized = Headers.remove(headers, BROWSER_UPLOAD_HEADER);
    return isEligibleBrowserUploadPeer(facts)
      ? Headers.set(sanitized, BROWSER_UPLOAD_HEADER, capability)
      : sanitized;
  };
  const layer = Layer.succeed(BrowserUploadPeerAuthority, (effect, options) =>
    Option.contains(Headers.get(options.headers, BROWSER_UPLOAD_HEADER), capability)
      ? effect
      : Effect.fail(
          new BrowserUploadAuthorizationError({
            code: "unauthorized",
            message: "Browser uploads require a direct loopback connection.",
          }),
        ),
  );
  return { authorizeHeaders, layer };
}
