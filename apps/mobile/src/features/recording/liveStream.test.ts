import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LiveStreamClient, type LiveTurn, MAX_UNCOMMITTED_PACKETS, ROTATE_AFTER_MS, type SocketLike, START_TIMEOUT_MS } from './liveStream';

class FakeSocket implements SocketLike {
  readyState = 1;
  sent: string[] = [];
  onmessage: SocketLike['onmessage'] = null;
  onerror: SocketLike['onerror'] = null;
  onclose: SocketLike['onclose'] = null;
  send(data: string) {
    this.sent.push((JSON.parse(data) as { audio_base_64: string }).audio_base_64);
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.(undefined as never);
  }
  msg(message_type: string, extra: object = {}) {
    this.onmessage?.({ data: JSON.stringify({ message_type, ...extra }) });
  }
}

let sockets: FakeSocket[];
let online: boolean;
let refuse: boolean;
let last: { committed: string; partial: string; turns: LiveTurn[] };
let unavailable: string[];
let client: LiveStreamClient;
let n: number;

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
/** Speak for `packets` × 250 ms; packets are named p1, p2, … */
async function speak(packets: number) {
  for (let i = 0; i < packets; i++) {
    client.audio(`p${++n}`);
    await tick(250);
  }
}
const sock = () => sockets[sockets.length - 1]!;

beforeEach(() => {
  vi.useFakeTimers();
  sockets = [];
  online = true;
  refuse = false;
  unavailable = [];
  n = 0;
  last = { committed: '', partial: '', turns: [] };
  client = new LiveStreamClient({
    open: async () => {
      if (refuse) throw new Error('refused');
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    isOnline: () => online,
    onUpdate: (u) => (last = u),
    onUnavailable: (text) => unavailable.push(text),
  });
});
afterEach(() => {
  client.stop();
  vi.useRealTimers();
});

describe('LiveStreamClient', () => {
  it('sends speech from before the session was ready, once', async () => {
    client.start();
    await speak(3);
    expect(sock().sent).toEqual([]);
    sock().msg('session_started');
    await speak(1);
    expect(sock().sent).toEqual(['p1', 'p2', 'p3', 'p4']);
  });

  it('a dropped session replays only what was not committed: nothing missing, nothing twice', async () => {
    client.start();
    await tick();
    sock().msg('session_started');
    await speak(40);
    sock().msg('committed_transcript', { text: 'First sentence.', segment_index: 0 });
    await speak(8); // p41…p48 not committed yet
    sock().msg('partial_transcript', { text: 'second' });
    expect(last.partial).toBe('second');
    sock().close();
    expect(last).toMatchObject({ committed: 'First sentence.', partial: '' });
    await tick(1);
    expect(sockets).toHaveLength(2);
    sock().msg('session_started');
    expect(sock().sent.slice(-8)).toEqual(['p41', 'p42', 'p43', 'p44', 'p45', 'p46', 'p47', 'p48']);
    expect(sock().sent.length).toBeLessThanOrEqual(8 + 3); // at most the short tail from before the commit
    sock().msg('committed_transcript', { text: 'Second sentence.', segment_index: 0 });
    expect(last.committed).toBe('First sentence. Second sentence.');
    expect(last.turns.map((t) => t.text).join(' ')).toBe('First sentence. Second sentence.');
  });

  it('renews an old session at a commit and still takes its late speaker labels', async () => {
    client.start();
    await tick();
    const first = sock();
    first.msg('session_started');
    await speak(ROTATE_AFTER_MS / 250 + 4);
    first.msg('committed_transcript', { text: 'Hello.', segment_index: 0 });
    await tick();
    expect(sockets).toHaveLength(2);
    first.msg('diarized_transcript', { segment_index: 0, words: [{ text: 'Hello.', speaker_id: 'speaker_1' }] });
    expect(last.turns).toEqual([{ speaker: 2, text: 'Hello.' }]);
    await tick(5000);
    expect(first.readyState).toBe(3);
    expect(sockets).toHaveLength(2); // the old socket closing is not a drop
  });

  it('network lost and back in mid-recording: waits, then goes on with the same text', async () => {
    client.start();
    await tick();
    sock().msg('session_started');
    await speak(40);
    sock().msg('committed_transcript', { text: 'Before.', segment_index: 0 });
    online = false;
    refuse = true;
    sock().close();
    await speak(480); // two minutes without a network
    expect(unavailable).toEqual([]);
    online = true;
    refuse = false;
    await speak(16);
    expect(sockets).toHaveLength(2);
    sock().msg('session_started');
    expect(sock().sent.length).toBe(MAX_UNCOMMITTED_PACKETS);
    sock().msg('committed_transcript', { text: 'After.', segment_index: 0 });
    expect(last.committed).toBe('Before. After.');
  });

  it('gives up after three refusals and hands over the text shown so far', async () => {
    refuse = true;
    client.start();
    await speak(40);
    expect(unavailable).toEqual(['']);
  });

  it('a relay that starts sessions and ends them at once does not loop for ever', async () => {
    client.start();
    for (let i = 0; i < 10; i++) {
      await speak(4);
      if (sock().readyState === 1) {
        sock().msg('session_started');
        sock().close();
      }
    }
    await speak(40);
    expect(sockets).toHaveLength(3);
    expect(unavailable).toEqual(['']);
  });

  it('a socket that never starts a session is replaced', async () => {
    client.start();
    await speak(START_TIMEOUT_MS / 250 + 8);
    expect(sockets).toHaveLength(2);
  });

  it('paused recording: an ended session is not reopened until audio flows again', async () => {
    client.start();
    await tick();
    sock().msg('session_started');
    await speak(40);
    await tick(60_000); // paused
    sock().close();
    await tick(600_000);
    expect(sockets).toHaveLength(1);
    await speak(1);
    expect(sockets).toHaveLength(2);
  });

  it('nothing happens after stop()', async () => {
    client.start();
    await tick();
    client.stop();
    await speak(8);
    expect(sockets).toHaveLength(1);
    expect(unavailable).toEqual([]);
  });
});
