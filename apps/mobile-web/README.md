# `@bigbud/mobile-web`

The mobile companion connects to an existing bigbud backend. The mobile app URL serves the interface; the backend URL identifies the machine running your chats and agents. Your phone must be able to reach both.

## Pair a phone

1. In bigbud, open **Settings → Remote → Mobile Remote** and enable mobile remote control.
2. For **Mobile app URL**, choose **bigbud** for the hosted companion or **Custom** for your deployment. Enter the base URL without `/mobile`; bigbud adds that path. In development, **Local** can use a running mobile dev server.
3. Set **Backend URL** to an origin reachable from the phone, without a desktop token. For access outside your local network, see the [Tailscale Serve guide](../../docs/REMOTE_ACCESS.md#mobile-companion).
4. Choose **Create pairing link** and scan the QR code or open the link on your phone. Treat both as private: the link carries a pairing secret. The companion gets its own authenticated `/mobile-ws` session.

## Development

From the repository root, `bun run dev` starts the backend and both web clients. `bun run dev:mobile-web` starts only the mobile interface. Use the actual ports printed by the runner. On a physical phone, `localhost` refers to the phone, not your development machine.

See the [browser validation guide](tests/browser/README.md) for recovery, delivery and layout fixtures. Browser fixtures do not establish that a deployed backend is reachable from a phone.
