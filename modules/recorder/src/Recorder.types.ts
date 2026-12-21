/** Public types for the recorder native module (AI_RECAP_TECHNICAL_ARCHITECTURE.md §7.1). */

export interface RecordOptions {
  /** Chunk rotation length in seconds (30–300, default 60). */
  chunkSeconds: number;
  /** Capture sample rate; 16000 is enough for speech ASR. */
  sampleRate?: number;
  /** AAC encoder bitrate in bits/s. 64000 = Standard; 128000 = High. Default 64000. */
  bitRate?: number;
}

export interface RecordResult {
  durationSeconds: number;
  chunkCount: number;
}

export interface DurationEvent {
  seconds: number;
}

/** Live microphone level, 0 (silence) … 1 (full scale), ~12 Hz while recording. */
export interface LevelEvent {
  level: number;
}

export interface ChunkClosedEvent {
  index: number;
  /** Path relative to the recap directory, e.g. "chunks/chunk_0001.m4a". */
  relativePath: string;
  startOffset: number;
  duration: number;
  byteSize: number;
}

export interface InterruptedEvent {
  reason: string;
}

export interface RecorderErrorEvent {
  code: string;
  message: string;
}

/** Remote-control command from the Apple Watch app. */
export interface WatchCommandEvent {
  command: 'start' | 'pause' | 'resume' | 'finish' | (string & {});
}

export type WatchRecorderState = 'idle' | 'recording' | 'paused' | 'finishing';

/** One piece produced by `Recorder.splitAudioFile`. */
export interface AudioFilePart {
  uri: string;
  fileName: string;
  duration: number;
  byteSize: number;
}

/** A recording captured on the Apple Watch was imported into recap storage. */
export interface WatchRecordingReceivedEvent {
  recapId: string;
  source: 'watch';
  /** Epoch ms when the watch started recording. */
  startedAt: number;
  durationSeconds: number;
  receivedAt: number;
}

export interface RecorderEvents {
  duration: DurationEvent;
  level: LevelEvent;
  chunkClosed: ChunkClosedEvent;
  interrupted: InterruptedEvent;
  resumed: Record<string, never>;
  error: RecorderErrorEvent;
  watchCommand: WatchCommandEvent;
  watchRecordingReceived: WatchRecordingReceivedEvent;
  /** iOS 26+: the system's continued-processing task (progress card) started / ended. */
  continuedProcessing: { running: boolean };
  /** Real-time transcript while recording: finished text + the sentence still being recognized. */
  liveTranscript: LiveTranscriptEvent;
  /** Cloud live text: a short audio piece (cut at a pause) ready to transcribe; delete it afterwards. */
  liveSegment: { uri: string; index: number; duration: number };
  /** Streaming live text: ~250 ms of microphone audio as base64 PCM16 16 kHz mono. */
  liveAudio: { pcm: string };
}

export interface LiveTranscriptEvent {
  committed: string;
  partial: string;
}

/** How live transcription runs: Apple on-device, Apple server, or not available (language/permission/old build). */
export type LiveTranscriptMode = 'on-device' | 'server' | 'unsupported' | 'denied';

export type RecorderEventName = keyof RecorderEvents;
