export type SignalPayload =
  | { type: "offer"; sdp: string }
  | { type: "answer"; sdp: string }
  | { type: "ice"; candidate: RTCIceCandidateInit }
  | { type: "pubkey"; raw: string };

export interface SignalingAdapter {
  send(to: string, signal: SignalPayload): Promise<void> | void;
  onSignal(handler: (from: string, signal: SignalPayload) => void): () => void;
}

export interface TransportConfig {
  signaling: SignalingAdapter;
  iceServers?: RTCIceServer[];
  chunkSize?: number;
  maxBufferedAmount?: number;
}

export type ConnectionState =
  | "idle"
  | "connecting"
  | "handshaking"
  | "connected"
  | "disconnected"
  | "failed";

export interface TransportEvents {
  state: (state: ConnectionState) => void;
  message: (data: Uint8Array) => void;
  text: (text: string) => void;
  error: (error: Error) => void;
}
