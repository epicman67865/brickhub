// Game sounds, made on the spot with Web Audio (no files to download).
// One-shots: play(name, { volume, pitch }). Loops: loop(name) → { set(volume, pitch, pan), stop() }.
const MUTE_KEY = "bh-mute";
let ctx = null, master = null, noiseBuf = null;
let muted = false;
try { muted = localStorage.getItem(MUTE_KEY) === "1"; } catch { /* no storage */ }

function audio() {
  if (!ctx) {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.5;
    const comp = ctx.createDynamicsCompressor(); // many sounds at once never get painfully loud
    master.connect(comp).connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return ctx;
}
// Browsers only allow sound after a click or key press.
for (const ev of ["pointerdown", "keydown"]) globalThis.addEventListener?.(ev, () => { const a = audio(); if (a?.state === "suspended") a.resume().catch(() => {}); }, { capture: true });

// One note: wave, from → to pitch (Hz), start, length, loudness.
function tone(out, type, f0, f1, at, len, vol, p) {
  const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + at;
  o.type = type;
  o.frequency.setValueAtTime(Math.max(1, f0 * p), t);
  o.frequency.exponentialRampToValueAtTime(Math.max(1, f1 * p), t + len);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + Math.min(0.01, len / 4));
  g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  o.connect(g).connect(out);
  o.start(t);
  o.stop(t + len + 0.02);
}
// A burst of noise through a filter that slides from f0 to f1.
function hiss(out, type, f0, f1, at, len, vol, p, q = 1) {
  const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(), t = ctx.currentTime + at;
  s.buffer = noiseBuf;
  s.loop = true;
  f.type = type;
  f.Q.value = q;
  f.frequency.setValueAtTime(f0 * p, t);
  f.frequency.exponentialRampToValueAtTime(Math.max(20, f1 * p), t + len);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  s.connect(f).connect(g).connect(out);
  s.start(t, Math.random());
  s.stop(t + len + 0.02);
}
const notes = (list, type, step, len, vol) => (o, p) => list.forEach((f, i) => tone(o, type, f, f, i * step, len, vol, p));

const ONE_SHOTS = {
  click: (o, p) => tone(o, "square", 900, 500, 0, 0.05, 0.25, p),
  pop: (o, p) => tone(o, "sine", 300, 900, 0, 0.09, 0.5, p),
  beep: (o, p) => tone(o, "sine", 880, 880, 0, 0.18, 0.4, p),
  coin: (o, p) => { tone(o, "square", 988, 988, 0, 0.08, 0.22, p); tone(o, "square", 1319, 1319, 0.08, 0.3, 0.22, p); },
  ding: (o, p) => { tone(o, "sine", 1568, 1568, 0, 0.9, 0.4, p); tone(o, "sine", 3136, 3136, 0, 0.4, 0.12, p); },
  powerup: notes([392, 523, 659, 784, 1047], "square", 0.06, 0.12, 0.2),
  win: notes([523, 659, 784, 1047, 784, 1047], "triangle", 0.13, 0.28, 0.5),
  lose: notes([392, 370, 349, 294], "triangle", 0.22, 0.34, 0.5),
  wrong: (o, p) => { tone(o, "sawtooth", 160, 150, 0, 0.16, 0.3, p); tone(o, "sawtooth", 120, 110, 0.18, 0.28, 0.3, p); },
  jump: (o, p) => tone(o, "square", 220, 620, 0, 0.18, 0.2, p),
  hit: (o, p) => { hiss(o, "lowpass", 1800, 200, 0, 0.12, 0.9, p); tone(o, "sine", 160, 60, 0, 0.14, 0.7, p); },
  crash: (o, p) => { hiss(o, "bandpass", 2600, 500, 0, 0.6, 0.9, p, 0.6); tone(o, "square", 140, 50, 0, 0.25, 0.3, p); },
  shoot: (o, p) => { hiss(o, "lowpass", 5000, 300, 0, 0.18, 0.9, p); tone(o, "square", 260, 60, 0, 0.1, 0.35, p); },
  cannon: (o, p) => { hiss(o, "lowpass", 1600, 80, 0, 0.7, 1, p); tone(o, "sine", 120, 32, 0, 0.6, 1, p); },
  explosion: (o, p) => { hiss(o, "lowpass", 1100, 50, 0, 1.6, 1, p); tone(o, "sine", 90, 24, 0, 1.1, 1, p); hiss(o, "highpass", 3000, 1200, 0, 0.12, 0.4, p); },
  laser: (o, p) => tone(o, "sawtooth", 1800, 160, 0, 0.25, 0.28, p),
  whoosh: (o, p) => hiss(o, "bandpass", 400, 2400, 0, 0.4, 0.8, p, 1.5),
  splash: (o, p) => { hiss(o, "bandpass", 1400, 400, 0, 0.6, 0.8, p, 0.8); hiss(o, "highpass", 4000, 2500, 0.05, 0.35, 0.3, p); },
  door: (o, p) => { hiss(o, "bandpass", 300, 180, 0, 0.45, 0.7, p, 4); tone(o, "sine", 90, 50, 0.42, 0.14, 0.9, p); },
  bell: (o, p) => [1, 2.01, 2.76, 5.4].forEach((m, i) => tone(o, "sine", 440 * m, 440 * m, 0, 2 / (i + 1), 0.4 / (i + 1), p)),
  horn: (o, p) => { tone(o, "sawtooth", 311, 311, 0, 0.6, 0.2, p); tone(o, "sawtooth", 392, 392, 0, 0.6, 0.2, p); },
  countdown: (o, p) => tone(o, "square", 660, 660, 0, 0.14, 0.22, p),
  go: (o, p) => tone(o, "square", 1320, 1320, 0, 0.45, 0.25, p),
};
// Loops: build(out) → { nodes to stop, pitch(p) }.
const osc = (out, type, f, vol) => { const o = ctx.createOscillator(), g = ctx.createGain(); o.type = type; o.frequency.value = f; g.gain.value = vol; o.connect(g).connect(out); o.start(); return [o, f]; };
const wobble = (param, f, amount, type = "sine") => { const o = ctx.createOscillator(), g = ctx.createGain(); o.type = type; o.frequency.value = f; g.gain.value = amount; o.connect(g).connect(param); o.start(); return [o, f]; };
const windy = (out, type, f, vol, q = 1) => { const s = ctx.createBufferSource(), b = ctx.createBiquadFilter(), g = ctx.createGain(); s.buffer = noiseBuf; s.loop = true; b.type = type; b.frequency.value = f; b.Q.value = q; g.gain.value = vol; s.connect(b).connect(g).connect(out); s.start(); return { s, b, g, f }; };
const LOOPS = {
  engine(out) { const a = osc(out, "sawtooth", 55, 0.35), b = osc(out, "square", 27.5, 0.3), n = windy(out, "lowpass", 260, 0.3); return { osc: [a, b], noise: [n] }; },
  siren(out) { const a = osc(out, "sawtooth", 700, 0.2); return { osc: [a], extra: [wobble(a[0].frequency, 0.5, 250)] }; },
  alarm(out) { const g = ctx.createGain(); g.gain.value = 0.5; g.connect(out); const a = osc(g, "square", 880, 0.2); return { osc: [a], extra: [wobble(g.gain, 2, 0.5, "square")] }; },
  wind(out) { const n = windy(out, "bandpass", 500, 0.8, 0.7); return { noise: [n], extra: [wobble(n.b.frequency, 0.15, 250)] }; },
  fire(out) { const n = windy(out, "lowpass", 700, 0.6); return { noise: [n], extra: [wobble(n.g.gain, 9, 0.2, "square"), wobble(n.g.gain, 3.7, 0.15)] }; },
  hum(out) { return { osc: [osc(out, "sine", 110, 0.5), osc(out, "sine", 111.5, 0.4)] }; },
  heartbeat(out) { const g = ctx.createGain(); g.gain.value = 0; g.connect(out); const a = osc(g, "sine", 55, 1); return { osc: [a], extra: [wobble(g.gain, 1.1, 1)] }; },
};
export const SOUND_NAMES = Object.keys(ONE_SHOTS);
export const LOOP_NAMES = Object.keys(LOOPS);

const clampN = (n, lo, hi, d) => (Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d);
let playing = 0;
export function play(name, { volume = 1, pitch = 1, pan = 0 } = {}) {
  if (!Object.hasOwn(ONE_SHOTS, name) || muted || volume < 0.01 || playing > 24) return;
  const a = audio();
  if (!a || a.state !== "running") return;
  const g = a.createGain(), p = a.createStereoPanner();
  g.gain.value = clampN(volume, 0, 2, 1);
  p.pan.value = clampN(pan, -1, 1, 0);
  g.connect(p).connect(master);
  playing++;
  ONE_SHOTS[name](g, clampN(pitch, 0.25, 4, 1));
  setTimeout(() => { playing--; g.disconnect(); p.disconnect(); }, 2600);
}
// A sound that keeps going. It starts once the browser allows sound.
export function loop(name) {
  let parts = null, g = null, pan = null, stopped = false;
  const begin = () => {
    const a = audio();
    if (!a || a.state !== "running" || !Object.hasOwn(LOOPS, name)) return false;
    g = a.createGain();
    pan = a.createStereoPanner();
    g.gain.value = 0;
    g.connect(pan).connect(master);
    parts = LOOPS[name](g);
    return true;
  };
  return {
    set(volume, pitch, side = 0) {
      if (stopped || (!parts && (volume < 0.01 || !begin()))) return;
      const t = ctx.currentTime, p = clampN(pitch, 0.25, 4, 1);
      g.gain.setTargetAtTime(clampN(volume, 0, 2, 1), t, 0.06);
      pan.pan.setTargetAtTime(clampN(side, -1, 1, 0), t, 0.06);
      for (const [o, f] of parts.osc || []) o.frequency.setTargetAtTime(f * p, t, 0.06);
      for (const n of parts.noise || []) n.b.frequency.setTargetAtTime(n.f * p, t, 0.06);
    },
    stop() {
      stopped = true;
      if (!parts) return;
      for (const [o] of [...(parts.osc || []), ...(parts.extra || [])]) o.stop();
      for (const n of parts.noise || []) n.s.stop();
      g.disconnect();
      parts = null;
    },
  };
}
export const isMuted = () => muted;
export function setMuted(on) {
  muted = on;
  try { localStorage.setItem(MUTE_KEY, on ? "1" : "0"); } catch { /* no storage */ }
  if (master) master.gain.value = on ? 0 : 0.5;
}
