# p2p-e2ee

Zero-dependency **WebRTC P2P Encrypted DataChannel Transport SDK** with pluggable signaling and application-layer **ECDH P-256 + AES-256-GCM** end-to-end encryption.

## Features
- **Zero runtime dependencies** — built on native RTCPeerConnection and WebCrypto (crypto.subtle)
- **Application-layer E2EE** — ECDH P-256 key exchange + AES-256-GCM per-frame encryption on top of WebRTC DTLS
- **Pluggable signaling** — bring your own WebSocket, Supabase Realtime, MQTT, or QR/manual SDP adapter
- **Backpressure & chunking** — safe 16KB chunking with ufferedAmount flow control

## Quickstart

\\\	s
import { P2PE2EE, type SignalingAdapter } from "p2p-e2ee";

const signaling: SignalingAdapter = {
  send: (to, signal) => mySocket.send(JSON.stringify({ to, signal })),
  onSignal: (handler) => {
    const listener = (msg: { from: string; signal: any }) => handler(msg.from, msg.signal);
    mySocket.on("signal", listener);
    return () => mySocket.off("signal", listener);
  },
};

const peer = new P2PE2EE({ signaling });

peer.on("state", (state) => console.log("State:", state));
peer.on("text", (msg) => console.log("Received:", msg));

await peer.connect("peer-b");
await peer.sendText("Hello encrypted world!");
\\\

## License
MIT
