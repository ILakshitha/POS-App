// Short sounds so the cashier knows a scan worked without looking at the screen.

let audio: AudioContext | null = null;

function tone(frequency: number, durationMs: number): void {
  try {
    audio ??= new AudioContext();
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = frequency;
    gain.gain.value = 0.08;
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + durationMs / 1000);
  } catch {
    // No sound available: not worth interrupting a sale for.
  }
}

export const beepOk = () => tone(1400, 70);
export const beepError = () => tone(220, 250);
