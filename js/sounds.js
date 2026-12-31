// Synthesized move sounds with WebAudio — no audio files needed.
let ctx = null;

function audio() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) ctx = new AC();
  }
  if (ctx && ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function tone({ freq = 440, freqEnd = null, type = 'sine', dur = 0.1, vol = 0.18, delay = 0 }) {
  if (!sounds.enabled) return;
  const c = audio();
  if (!c) return;
  const t0 = c.currentTime + delay;
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (freqEnd) osc.frequency.exponentialRampToValueAtTime(freqEnd, t0 + dur);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain).connect(c.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

export const sounds = {
  enabled: true, // master switch (Settings)
  unlock() { audio(); }, // call from a user gesture
  select() { tone({ freq: 700, type: 'triangle', dur: 0.045, vol: 0.08 }); },
  move() { tone({ freq: 480, freqEnd: 340, type: 'triangle', dur: 0.09, vol: 0.22 }); },
  capture() {
    tone({ freq: 300, freqEnd: 140, type: 'sawtooth', dur: 0.14, vol: 0.24 });
    tone({ freq: 160, freqEnd: 70, type: 'square', dur: 0.1, vol: 0.12, delay: 0.02 });
  },
  castle() { tone({ freq: 480, freqEnd: 340, type: 'triangle', dur: 0.08, vol: 0.2 }); tone({ freq: 480, freqEnd: 340, type: 'triangle', dur: 0.08, vol: 0.2, delay: 0.1 }); },
  check() { tone({ freq: 880, type: 'sine', dur: 0.12, vol: 0.22 }); tone({ freq: 880, type: 'sine', dur: 0.16, vol: 0.22, delay: 0.14 }); },
  promote() { [523, 659, 784].forEach((f, i) => tone({ freq: f, type: 'triangle', dur: 0.12, vol: 0.18, delay: i * 0.07 })); },
  win() { [523, 659, 784, 1046].forEach((f, i) => tone({ freq: f, type: 'sine', dur: 0.18, vol: 0.2, delay: i * 0.12 })); },
  lose() { [392, 330, 262, 196].forEach((f, i) => tone({ freq: f, type: 'sine', dur: 0.2, vol: 0.18, delay: i * 0.14 })); },
  draw() { tone({ freq: 440, type: 'sine', dur: 0.2, vol: 0.18 }); tone({ freq: 440, type: 'sine', dur: 0.25, vol: 0.18, delay: 0.22 }); },
};
