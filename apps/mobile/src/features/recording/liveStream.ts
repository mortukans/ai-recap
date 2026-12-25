/**
 * Client side of the live-transcript stream (microphone PCM → our `live-stt` relay → Scribe v3 Live).
 * Pure logic — the socket, the clock and the network state are passed in — so every drop/replay path is
 * unit-tested (liveStream.test.ts). Display only: the recording and its saved transcript never depend on it.
 *
 * The relay connection does not live forever (the relay ends it after ~50–75 s; OpenRouter after 30 min),
 * and anything said since the last committed sentence would be lost with it. So:
 *  - every packet since the last commit is kept and replayed into the next session;
 *  - after ROTATE_AFTER_MS the session is renewed right after a commit, with new audio buffered until the
 *    new session is ready — no gap, only a moment of delay;
 *  - an unexpected drop reconnects and replays what was not committed yet;
 *  - while the network is gone or the recording is paused it waits instead of giving up or spinning.
 */

/** One speaker's consecutive words. speaker = 1-based, null = not labelled (yet). */
export interface LiveTurn {
  speaker: number | null;
  text: string;
}

export interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  onmessage: ((e: { data?: unknown }) => void) | null;
  onerror: ((e: never) => void) | null;
  onclose: ((e: never) => void) | null;
}

export interface LiveStreamDeps {
  /** Opens a socket to the relay (resolves before it is connected). */
  open(): Promise<SocketLike>;
  isOnline(): boolean;
  onUpdate(u: { committed: string; partial: string; turns: LiveTurn[] }): void;
  /** The relay can't be used (refused / unreachable MAX_FAILURES times in a row): switch to a fallback. */
  onUnavailable(committed: string): void;
}

const SOCKET_OPEN = 1;
/** Renew the stream session after this long, at the next committed sentence. */
export const ROTATE_AFTER_MS = 25_000;
/** Speech kept for replay after a dropped session: 60 s of 250 ms packets. */
export const MAX_UNCOMMITTED_PACKETS = 240;
/**
 * Newest packets kept even after a commit. A commit arrives a moment after the pause that caused it, so
 * the packets sent meanwhile can already hold the first words of the next sentence.
 */
export const COMMIT_TAIL_PACKETS = 3;
/** A socket that connects but never starts a session is dropped after this long. */
export const START_TIMEOUT_MS = 10_000;
/** A session that ends sooner than this counts as a failure (e.g. refused right after it started). */
export const MIN_SESSION_MS = 5_000;
export const MAX_FAILURES = 3;
/** No packet for this long = the recording is paused: don't reconnect until audio flows again. */
export const IDLE_MS = 2_000;
const OFFLINE_RETRY_MS = 3_000;
/** Let a just-committed sentence's speaker labels still arrive on a renewed session's old socket. */
const RETIRE_AFTER_MS = 4_000;

interface ServerMessage {
  message_type?: string;
  text?: string;
  segment_index?: number;
  words?: { text: string; type?: string; speaker_id?: string }[];
}

export class LiveStreamClient {
  private sock: SocketLike | null = null;
  private ready = false;
  private connecting = false;
  private stopped = false;
  private everStarted = false;
  private failures = 0;
  private sessionBase = 0; // segment_index restarts at 0 in every session → offset per session
  private lastAudioAt = 0;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private committed = '';
  private uncommitted: string[] = [];
  /** segment key → turns. committed_transcript fills a segment without speakers; the diarized_transcript
   *  that follows replaces it with per-speaker turns. */
  private segments = new Map<number, LiveTurn[]>();

  constructor(private readonly deps: LiveStreamDeps) {}

  start(): void {
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const s = this.sock;
    this.sock = null;
    if (s) closeQuietly(s);
  }

  /** One ~250 ms microphone packet (base64 PCM16 16 kHz mono). */
  audio(pcm: string): void {
    if (this.stopped) return;
    this.lastAudioAt = Date.now();
    this.uncommitted.push(pcm);
    if (this.uncommitted.length > MAX_UNCOMMITTED_PACKETS) this.uncommitted.shift();
    if (this.sock) {
      if (this.ready && this.sock.readyState === SOCKET_OPEN) this.sendOn(this.sock, pcm);
    } else if (!this.connecting && !this.retry) {
      void this.connect();
    }
  }

  private turns(): LiveTurn[] {
    const out: LiveTurn[] = [];
    for (const k of [...this.segments.keys()].sort((a, b) => a - b)) {
      for (const t of this.segments.get(k) ?? []) {
        const last = out[out.length - 1];
        if (last && (last.speaker === t.speaker || t.speaker === null)) last.text = `${last.text} ${t.text}`;
        else out.push({ ...t });
      }
    }
    return out;
  }

  private update(partial: string): void {
    if (!this.stopped) this.deps.onUpdate({ committed: this.committed, partial, turns: this.turns() });
  }

  private sendOn(sock: SocketLike, pcm: string): void {
    try {
      sock.send(JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: pcm, commit: false, sample_rate: 16000 }));
    } catch {
      /* the close handler takes over */
    }
  }

  private async connect(): Promise<void> {
    if (this.connecting || this.sock || this.stopped) return;
    this.connecting = true;
    let sock: SocketLike;
    try {
      sock = await this.deps.open();
    } catch {
      this.connecting = false;
      this.failed();
      return;
    }
    this.connecting = false;
    if (this.stopped) {
      closeQuietly(sock);
      return;
    }
    this.attach(sock);
  }

  private attach(sock: SocketLike): void {
    const base = (this.sessionBase += 100_000);
    const openedAt = Date.now();
    let started = false;
    let partial = '';
    this.sock = sock;
    this.ready = false;

    const dropped = () => {
      clearTimeout(startTimer);
      if (this.sock !== sock) return; // a renewed session's old socket closing — expected
      this.sock = null;
      this.ready = false;
      closeQuietly(sock);
      if (this.stopped) return;
      this.update(''); // the uncommitted speech is re-sent to the next session, so drop its draft text
      if (!started || Date.now() - openedAt < MIN_SESSION_MS) {
        this.failed();
      } else {
        this.failures = 0;
        this.reconnect(0);
      }
    };
    const startTimer = setTimeout(() => {
      if (!started) dropped();
    }, START_TIMEOUT_MS);

    sock.onerror = dropped;
    sock.onclose = dropped;
    sock.onmessage = (e) => {
      let m: ServerMessage;
      try {
        m = JSON.parse(String(e.data)) as ServerMessage;
      } catch {
        return;
      }
      const current = this.sock === sock;
      switch (m.message_type) {
        case 'session_started':
          if (!current || started) return;
          started = true;
          clearTimeout(startTimer);
          this.everStarted = true;
          this.ready = true;
          for (const pcm of this.uncommitted) this.sendOn(sock, pcm);
          break;
        case 'partial_transcript':
          partial = (m.text ?? '').trim();
          if (current) this.update(partial);
          break;
        case 'committed_transcript': {
          const piece = (m.text ?? '').trim();
          const idx = base + (m.segment_index ?? this.segments.size);
          if (piece) this.committed = this.committed ? `${this.committed} ${piece}` : piece;
          if (piece && !this.segments.has(idx)) this.segments.set(idx, [{ speaker: null, text: piece }]);
          if (current) {
            this.uncommitted = this.uncommitted.slice(-COMMIT_TAIL_PACKETS);
            if (Date.now() - openedAt > ROTATE_AFTER_MS) {
              this.sock = null;
              this.ready = false;
              this.failures = 0;
              setTimeout(() => closeQuietly(sock), RETIRE_AFTER_MS);
              void this.connect();
            }
          }
          this.update('');
          break;
        }
        case 'diarized_transcript':
          if (!m.words || m.segment_index === undefined) return;
          this.segments.set(base + m.segment_index, turnsFromWords(m.words));
          this.update(current ? partial : '');
          break;
        default:
          break;
      }
      if (m.message_type === 'committed_transcript') partial = '';
    };
  }

  private failed(): void {
    // Network gone in the middle of a recording: that says nothing about the relay — wait for it.
    if (this.everStarted && !this.deps.isOnline()) {
      this.reconnect(OFFLINE_RETRY_MS);
      return;
    }
    this.failures += 1;
    if (this.failures >= MAX_FAILURES) {
      this.stop();
      this.deps.onUnavailable(this.committed);
      return;
    }
    this.reconnect(1000 * this.failures);
  }

  private reconnect(delayMs: number): void {
    if (this.retry || this.stopped) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      // Paused: nothing to transcribe, and an idle session would only be opened and dropped again and
      // again. The next packet connects.
      if (Date.now() - this.lastAudioAt > IDLE_MS) return;
      if (this.everStarted && !this.deps.isOnline()) {
        this.reconnect(OFFLINE_RETRY_MS);
        return;
      }
      void this.connect();
    }, delayMs);
  }
}

function closeQuietly(s: SocketLike): void {
  try {
    s.close();
  } catch {
    /* already closed */
  }
}

function turnsFromWords(words: { text: string; type?: string; speaker_id?: string }[]): LiveTurn[] {
  const turns: LiveTurn[] = [];
  for (const w of words) {
    const digits = (w.speaker_id ?? '').replace(/\D/g, '');
    const speaker = digits ? Number(digits) + 1 : null;
    const last = turns[turns.length - 1];
    if (last && (last.speaker === speaker || w.type === 'spacing')) last.text += w.text;
    else turns.push({ speaker, text: w.text });
  }
  return turns.map((t) => ({ ...t, text: t.text.trim() })).filter((t) => t.text);
}
