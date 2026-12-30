import {
  deriveSharedKey,
  decryptFrame,
  encryptFrame,
  exportPublicKey,
  generateIdentity,
} from "./crypto.js";
import type {
  ConnectionState,
  SignalPayload,
  TransportConfig,
  TransportEvents,
} from "./types.js";

const DEFAULT_ICE: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
];

export class P2PE2EE {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private keyPair: CryptoKeyPair | null = null;
  private sharedKey: CryptoKey | null = null;
  private remotePeerId: string | null = null;
  private unsubscribeSignal: (() => void) | null = null;
  private state: ConnectionState = "idle";
  private listeners: { [K in keyof TransportEvents]?: Set<TransportEvents[K]> } = {};

  private readonly chunkSize: number;
  private readonly maxBufferedAmount: number;
  private readonly decoder = new TextDecoder();
  private readonly encoder = new TextEncoder();

  constructor(private readonly config: TransportConfig) {
    this.chunkSize = config.chunkSize ?? 16 * 1024;
    this.maxBufferedAmount = config.maxBufferedAmount ?? 256 * 1024;

    this.unsubscribeSignal = this.config.signaling.onSignal((from, signal) => {
      this.handleSignal(from, signal).catch((err) => this.emit("error", err));
    });
  }

  on<K extends keyof TransportEvents>(event: K, fn: TransportEvents[K]): () => void {
    if (!this.listeners[event]) this.listeners[event] = new Set() as never;
    this.listeners[event]!.add(fn);
    return () => this.listeners[event]?.delete(fn);
  }

  private emit<K extends keyof TransportEvents>(
    event: K,
    ...args: Parameters<TransportEvents[K]>
  ): void {
    this.listeners[event]?.forEach((fn) => (fn as Function)(...args));
  }

  private setState(next: ConnectionState): void {
    if (this.state !== next) {
      this.state = next;
      this.emit("state", next);
    }
  }

  async connect(remotePeerId: string): Promise<void> {
    this.remotePeerId = remotePeerId;
    this.setState("connecting");
    await this.setupPeerConnection();

    this.dc = this.pc!.createDataChannel("p2p-e2ee", { ordered: true });
    this.bindDataChannel(this.dc);

    const offer = await this.pc!.createOffer();
    await this.pc!.setLocalDescription(offer);
    await this.config.signaling.send(remotePeerId, {
      type: "offer",
      sdp: offer.sdp ?? "",
    });
  }

  async sendText(text: string): Promise<void> {
    await this.send(this.encoder.encode(text), true);
  }

  async send(data: Uint8Array, isText = false): Promise<void> {
    if (!this.dc || this.dc.readyState !== "open" || !this.sharedKey) {
      throw new Error("Transport is not connected or E2EE handshake is incomplete.");
    }

    const header = new Uint8Array(1 + data.byteLength);
    header[0] = isText ? 1 : 0;
    header.set(data, 1);

    for (let offset = 0; offset < header.byteLength; offset += this.chunkSize) {
      const slice = header.slice(offset, offset + this.chunkSize);
      const encrypted = await encryptFrame(this.sharedKey, slice);
      await this.waitForBuffer();
      this.dc.send(encrypted.buffer as ArrayBuffer);
    }
  }

  close(): void {
    this.unsubscribeSignal?.();
    this.dc?.close();
    this.pc?.close();
    this.dc = null;
    this.pc = null;
    this.sharedKey = null;
    this.setState("disconnected");
  }

  private async setupPeerConnection(): Promise<void> {
    if (!this.keyPair) {
      this.keyPair = await generateIdentity();
    }

    this.pc = new RTCPeerConnection({
      iceServers: this.config.iceServers ?? DEFAULT_ICE,
    });

    this.pc.onicecandidate = (e) => {
      if (e.candidate && this.remotePeerId) {
        this.config.signaling.send(this.remotePeerId, {
          type: "ice",
          candidate: e.candidate.toJSON(),
        });
      }
    };

    this.pc.onconnectionstatechange = () => {
      const s = this.pc?.connectionState;
      if (s === "failed") this.setState("failed");
      if (s === "disconnected" || s === "closed") this.setState("disconnected");
    };

    this.pc.ondatachannel = (e) => {
      this.dc = e.channel;
      this.bindDataChannel(this.dc);
    };
  }

  private bindDataChannel(dc: RTCDataChannel): void {
    dc.binaryType = "arraybuffer";

    dc.onopen = async () => {
      this.setState("handshaking");
      if (!this.keyPair) this.keyPair = await generateIdentity();
      const pub = await exportPublicKey(this.keyPair.publicKey);
      if (this.remotePeerId) {
        await this.config.signaling.send(this.remotePeerId, {
          type: "pubkey",
          raw: pub,
        });
      }
      if (this.sharedKey) this.setState("connected");
    };

    dc.onmessage = async (e) => {
      if (!this.sharedKey) return;
      try {
        const frame = new Uint8Array(e.data as ArrayBuffer);
        const decrypted = await decryptFrame(this.sharedKey, frame);
        const isText = decrypted[0] === 1;
        const payload = decrypted.slice(1);
        if (isText) {
          this.emit("text", this.decoder.decode(payload));
        } else {
          this.emit("message", payload);
        }
      } catch (err) {
        this.emit("error", err instanceof Error ? err : new Error(String(err)));
      }
    };

    dc.onclose = () => this.setState("disconnected");
  }

  private async handleSignal(from: string, signal: SignalPayload): Promise<void> {
    this.remotePeerId = from;

    if (signal.type === "offer") {
      this.setState("connecting");
      await this.setupPeerConnection();
      await this.pc!.setRemoteDescription({ type: "offer", sdp: signal.sdp });
      const answer = await this.pc!.createAnswer();
      await this.pc!.setLocalDescription(answer);
      await this.config.signaling.send(from, {
        type: "answer",
        sdp: answer.sdp ?? "",
      });
      return;
    }

    if (signal.type === "answer" && this.pc) {
      await this.pc.setRemoteDescription({ type: "answer", sdp: signal.sdp });
      return;
    }

    if (signal.type === "ice" && this.pc) {
      await this.pc.addIceCandidate(signal.candidate);
      return;
    }

    if (signal.type === "pubkey") {
      if (!this.keyPair) this.keyPair = await generateIdentity();
      this.sharedKey = await deriveSharedKey(this.keyPair.privateKey, signal.raw);
      if (this.dc?.readyState === "open") {
        this.setState("connected");
      }
    }
  }

  private waitForBuffer(): Promise<void> {
    if (!this.dc || this.dc.bufferedAmount < this.maxBufferedAmount) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const check = () => {
        if (!this.dc || this.dc.bufferedAmount < this.maxBufferedAmount) {
          resolve();
        } else {
          setTimeout(check, 10);
        }
      };
      check();
    });
  }
}

