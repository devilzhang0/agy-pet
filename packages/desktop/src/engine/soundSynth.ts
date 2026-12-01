/**
 * Zero-asset gentle 8-bit chiptune synthesizer built on Web Audio API.
 * Autoplay policy is already unlocked in WebView2 via `--autoplay-policy=no-user-gesture-required`.
 */

export type SoundCueKind = 'task_done' | 'pomodoro_done' | 'wellness';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!sharedAudioCtx && typeof AudioContext !== 'undefined') {
    sharedAudioCtx = new AudioContext();
  }
  if (sharedAudioCtx && sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume();
  }
  return sharedAudioCtx;
}

function playNotes(
  notes: Array<{ freq: number; startSec: number; durSec: number }>,
  wave: OscillatorType = 'triangle',
  peakGain = 0.11,
): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  const base = ctx.currentTime;

  for (const n of notes) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = wave;
    osc.frequency.setValueAtTime(n.freq, base + n.startSec);

    gain.gain.setValueAtTime(0.0001, base + n.startSec);
    gain.gain.linearRampToValueAtTime(peakGain, base + n.startSec + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, base + n.startSec + n.durSec);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(base + n.startSec);
    osc.stop(base + n.startSec + n.durSec + 0.02);
  }
}

export function playGentleChime(kind: SoundCueKind): void {
  try {
    if (kind === 'task_done') {
      playNotes(
        [
          { freq: 523.25, startSec: 0, durSec: 0.09 },
          { freq: 659.25, startSec: 0.08, durSec: 0.09 },
          { freq: 783.99, startSec: 0.16, durSec: 0.14 },
          { freq: 1046.5, startSec: 0.26, durSec: 0.22 },
        ],
        'triangle',
        0.11,
      );
    } else if (kind === 'pomodoro_done') {
      playNotes(
        [
          { freq: 587.33, startSec: 0, durSec: 0.1 },
          { freq: 739.99, startSec: 0.1, durSec: 0.1 },
          { freq: 880.0, startSec: 0.2, durSec: 0.12 },
          { freq: 1174.66, startSec: 0.32, durSec: 0.28 },
        ],
        'sine',
        0.13,
      );
    } else {
      playNotes(
        [
          { freq: 440.0, startSec: 0, durSec: 0.12 },
          { freq: 554.37, startSec: 0.13, durSec: 0.18 },
        ],
        'sine',
        0.09,
      );
    }
  } catch (err) {
    console.warn('[SoundSynth] Audio playback skipped:', err);
  }
}
