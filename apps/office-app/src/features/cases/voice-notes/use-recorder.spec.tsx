import { MAX_RECORDING_SECONDS } from '@nexlegtiq/shared-contracts';
import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';

import { audioProblem, clock, wholeSeconds } from './audio-file';
import { useRecorder } from './use-recorder';
import { FakeRecorder, fakeMicrophone, noMicrophone } from '../../../test/fake-recorder';
import { ACTIVITY_EVENT } from '../../auth';

const setup = () => {
  const onRecorded = vi.fn();
  const hook = renderHook(() => useRecorder(onRecorded), { wrapper: StrictMode });
  return { ...hook, onRecorded, start: () => act(() => hook.result.current.start()) };
};
const named = (name: string) => Object.assign(new Error(name), { name });

describe('useRecorder (D-291)', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] }));
  afterEach(() => {
    vi.useRealTimers();
    noMicrophone();
  });

  it('should record, show the time, hand over the audio and release the microphone', async () => {
    const { track } = fakeMicrophone();
    const { result, onRecorded, start } = setup();
    await start();
    expect(result.current.phase).toBe('recording');
    act(() => void vi.advanceTimersByTime(65_000));
    expect(result.current.seconds).toBe(65);
    act(() => result.current.stop());
    expect(result.current.phase).toBe('idle');
    expect(onRecorded).toHaveBeenCalledExactlyOnceWith({
      file: expect.any(Blob),
      filename: expect.stringMatching(/^voice-note-\d{4}(-\d\d){4}\.webm$/),
      seconds: 65,
    });
    expect(track.stop).toHaveBeenCalled();
  });

  it('should stop by itself after 15 minutes, counting as activity meanwhile', async () => {
    fakeMicrophone();
    const active = vi.fn();
    window.addEventListener(ACTIVITY_EVENT, active);
    const { result, onRecorded, start } = setup();
    await start();
    act(() => void vi.advanceTimersByTime(MAX_RECORDING_SECONDS * 1000 + 5_000));
    window.removeEventListener(ACTIVITY_EVENT, active);
    expect(result.current.phase).toBe('idle');
    expect(onRecorded.mock.calls[0]?.[0].seconds).toBe(MAX_RECORDING_SECONDS);
    expect(active.mock.calls.length).toBeGreaterThan(20);
  });

  it('should keep what was recorded when the browser ends the recording', async () => {
    fakeMicrophone();
    const { result, onRecorded, start } = setup();
    await start();
    act(() => FakeRecorder.last?.stop());
    expect(result.current.phase).toBe('idle');
    expect(onRecorded).toHaveBeenCalledTimes(1);
  });

  it('should drop a cancelled recording, and release the microphone when the page is left', async () => {
    const { track } = fakeMicrophone();
    const { result, onRecorded, start, unmount } = setup();
    await start();
    act(() => result.current.cancel());
    expect(result.current.phase).toBe('idle');
    expect(track.stop).toHaveBeenCalledTimes(1);
    await start();
    unmount();
    expect(track.stop).toHaveBeenCalledTimes(2);
    expect(onRecorded).not.toHaveBeenCalled();
  });

  it('should release a microphone allowed after the page was left', async () => {
    const { track, getUserMedia } = fakeMicrophone();
    let allow: (stream: unknown) => void = () => undefined;
    getUserMedia.mockReturnValue(new Promise((resolve) => (allow = resolve)));
    const { result, unmount } = setup();
    let started: Promise<void> | undefined;
    act(() => void (started = result.current.start()));
    expect(result.current.phase).toBe('requesting');
    unmount();
    allow({ getTracks: () => [track] });
    await started;
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(FakeRecorder.last).toBeUndefined();
  });

  it.each([
    ['NotAllowedError', 'denied'],
    ['NotFoundError', 'noDevice'],
    ['NotReadableError', 'failed'],
  ])('should explain %s as %s', async (name, problem) => {
    const { getUserMedia } = fakeMicrophone();
    getUserMedia.mockRejectedValue(named(name));
    const { result, start } = setup();
    await start();
    expect(result.current).toMatchObject({ phase: 'idle', problem });
    act(() => result.current.clearProblem());
    expect(result.current.problem).toBeNull();
  });

  it('should say so when nothing was recorded or the browser cannot record', async () => {
    fakeMicrophone();
    const { result, onRecorded, start } = setup();
    await start();
    act(() => {
      if (FakeRecorder.last) FakeRecorder.last.data = new Blob([]);
      result.current.stop();
    });
    expect(result.current.problem).toBe('failed');
    expect(onRecorded).not.toHaveBeenCalled();
    FakeRecorder.supported = [];
    await start();
    expect(result.current.problem).toBe('unsupported');
    noMicrophone();
    await start();
    expect(result.current.problem).toBe('unsupported');
  });

  it('should record MP4 where WebM and Ogg are not available (Safari)', async () => {
    fakeMicrophone();
    FakeRecorder.supported = ['audio/mp4'];
    const { result, onRecorded, start } = setup();
    await start();
    act(() => result.current.stop());
    expect(onRecorded.mock.calls[0]?.[0].filename).toMatch(/\.m4a$/);
  });
});

describe('audio files', () => {
  it('should check a picked file and write lengths', () => {
    expect(audioProblem({ name: 'A.MP3', size: 1 })).toBeNull();
    expect(audioProblem({ name: 'a.pdf', size: 1 })).toBe('type');
    expect(audioProblem({ name: 'mp3', size: 1 })).toBe('type');
    expect(audioProblem({ name: 'a.mp3', size: 0 })).toBe('empty');
    expect(audioProblem({ name: 'a.mp3', size: 50 * 1024 * 1024 + 1 })).toBe('size');
    expect([0.2, 61.6, Infinity, NaN, 90_000].map(wholeSeconds)).toEqual([1, 62, null, null, null]);
    expect(clock(65, (d) => d)).toBe('1:05');
    expect(clock(3661, (d) => d)).toBe('1:01:01');
  });
});
