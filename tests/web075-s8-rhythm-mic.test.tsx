// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import OstinatoRhythmDemo, { BEAT_MS, COUNT_IN } from "@/components/projects/OstinatoRhythmDemo";
import type { OstinatoDemoText } from "@/components/projects/OstinatoDemoArea";
import en from "../messages/en.json";

const text = en.ostinatoDemo as unknown as OstinatoDemoText;

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, "mediaDevices", { value: undefined, configurable: true });
});

const has = (id: string) => screen.getByTestId(id).textContent ?? "";
const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe("OstinatoRhythmDemo microphone and audio clock (WEB-075 slice 8)", () => {
  it("counts a loud sound as a tap while listening, and stops listening when switched off", async () => {
    let level = 0; // sample amplitude the fake analyser reports
    class FakeAudio {
      currentTime = 0;
      destination = {};
      resume = () => Promise.resolve();
      close = () => Promise.resolve();
      createOscillator = () => ({ frequency: {}, connect: () => ({ connect: () => {} }), start() {}, stop() {} });
      createGain = () => ({ gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} } });
      createAnalyser = () => ({ fftSize: 0, getFloatTimeDomainData: (b: Float32Array) => b.fill(level) });
      createMediaStreamSource = () => ({ connect: () => {} });
    }
    vi.stubGlobal("AudioContext", FakeAudio);
    const stop = vi.fn();
    const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] });
    Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });

    render(<OstinatoRhythmDemo text={text} />);
    await act(async () => void fireEvent.click(screen.getByTestId("rhythm-mic")));
    expect(has("rhythm-mic-on")).toBe(text.micOn);

    await act(async () => void fireEvent.click(screen.getByTestId("rhythm-start")));
    advance(150 + COUNT_IN * BEAT_MS); // first scored beat
    level = 0.5; // a clap on the beat
    advance(40);
    expect(has("rhythm-last")).toContain("Perfect");
    level = 0;
    advance(100);

    await act(async () => void fireEvent.click(screen.getByTestId("rhythm-mic")));
    expect(screen.queryByTestId("rhythm-mic-on")).toBeNull();
    expect(stop).toHaveBeenCalledTimes(1); // the microphone is released
    expect(screen.getByTestId("rhythm-mic").getAttribute("aria-pressed")).toBe("false");
  });

  it("still runs a round on the legacy webkit context, and with no audio context at all", () => {
    class Legacy {
      currentTime = 0;
      baseLatency = 0.01; // no getOutputTimestamp: the latency-corrected clock is used
      destination = {};
      resume = () => Promise.resolve();
      close = () => Promise.resolve();
      createOscillator = () => {
        throw new Error("no sound"); // sound is best effort
      };
    }
    vi.stubGlobal("AudioContext", undefined);
    vi.stubGlobal("webkitAudioContext", Legacy);
    const first = render(<OstinatoRhythmDemo text={text} />);
    fireEvent.click(screen.getByTestId("rhythm-start"));
    act(() => void vi.advanceTimersByTime(0));
    first.unmount();

    vi.stubGlobal("webkitAudioContext", undefined);
    render(<OstinatoRhythmDemo text={text} />);
    expect(screen.queryByTestId("rhythm-mic")).toBeNull(); // no mediaDevices: no microphone button
    fireEvent.click(screen.getByTestId("rhythm-start"));
    expect(screen.getByTestId("rhythm-tap")).toBeTruthy(); // begins at once without an audio clock
    advance(150 + 8 * BEAT_MS + COUNT_IN * BEAT_MS + 400);
    expect(has("rhythm-accuracy")).toBe("Timing accuracy: 0%");
  });
});
