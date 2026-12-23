import { type Mock, vi } from 'vitest';

/** jsdom has no media devices: a `MediaRecorder` and a microphone the test drives. */
export class FakeRecorder {
  static supported = ['audio/webm;codecs=opus'];
  static last: FakeRecorder | undefined;
  static readonly isTypeSupported = (type: string) => FakeRecorder.supported.includes(type);
  state: 'inactive' | 'recording' = 'inactive';
  data = new Blob(['audio']);
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;

  constructor(
    readonly stream: MediaStream,
    readonly options: MediaRecorderOptions,
  ) {
    FakeRecorder.last = this;
  }
  start() {
    this.state = 'recording';
  }
  /** Also how the browser ends it by itself, when the microphone is unplugged. */
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: this.data });
    this.onstop?.();
  }
}

/** Installs the fakes; returns the microphone's track (`stop` = released) and the permission prompt. */
export function fakeMicrophone(): { track: { stop: Mock }; getUserMedia: Mock } {
  const track = { stop: vi.fn() };
  const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [track] });
  FakeRecorder.supported = ['audio/webm;codecs=opus'];
  FakeRecorder.last = undefined;
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
  return { track, getUserMedia };
}

export function noMicrophone(): void {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'mediaDevices');
}
