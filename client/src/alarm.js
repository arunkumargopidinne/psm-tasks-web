// Reminder sounds, synthesised with the Web Audio API (no sound files to ship).
// The admin picks one in Settings; the choice arrives with every unread poll.
// Browsers only allow sound after one user interaction, so `unlockAudio()` runs on the first tap/key.

let ctx = null;
let timer = null;
let current = { name: 'chime', repeat: true };

function getCtx() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
  }
  return ctx;
}

export function unlockAudio() {
  const c = getCtx();
  if (c && c.state === 'suspended') c.resume().catch(() => {});
}

export const audioBlocked = () => !ctx || ctx.state !== 'running';

/** One note: sine/triangle with a soft attack and a natural decay. Optional overtone for bell-like colour. */
function note(c, at, freq, { dur = 0.9, vol = 0.18, type = 'sine', overtone = 0 } = {}) {
  const out = c.createGain();
  out.gain.setValueAtTime(0.0001, at);
  out.gain.exponentialRampToValueAtTime(vol, at + 0.015);
  out.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  out.connect(c.destination);
  const tones = [[freq, 1]];
  if (overtone) tones.push([freq * 2.76, overtone], [freq * 5.4, overtone / 3]);
  for (const [f, g] of tones) {
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = type;
    osc.frequency.value = f;
    gain.gain.value = g;
    osc.connect(gain).connect(out);
    osc.start(at);
    osc.stop(at + dur + 0.05);
  }
}

/** name → { label, play(ctx, t) }. Kept short (under ~1.5 s) and soft. */
export const SOUNDS = {
  chime: { label: 'Chime', play: (c, t) => { note(c, t, 784, { dur: 1.1 }); note(c, t + 0.18, 1047, { dur: 1.4 }); } },
  bell: { label: 'Desk bell', play: (c, t) => note(c, t, 1318, { dur: 1.6, vol: 0.14, overtone: 0.35 }) },
  marimba: {
    label: 'Marimba',
    play: (c, t) => [523, 659, 784].forEach((f, i) => note(c, t + i * 0.13, f, { dur: 0.45, vol: 0.2, type: 'triangle' })),
  },
  pulse: { label: 'Soft pulse', play: (c, t) => { note(c, t, 440, { dur: 0.35, vol: 0.16 }); note(c, t + 0.4, 440, { dur: 0.35, vol: 0.16 }); } },
  rise: {
    label: 'Gentle rise',
    play: (c, t) => [392, 494, 587, 784].forEach((f, i) => note(c, t + i * 0.11, f, { dur: 0.6, vol: 0.13 })),
  },
  classic: {
    label: 'Classic alarm',
    play: (c, t) => [0, 0.22, 0.44, 0.66].forEach((d, i) => note(c, t + d, i % 2 ? 784 : 988, { dur: 0.18, vol: 0.12, type: 'square' })),
  },
  none: { label: 'Silent (popup only)', play: () => {} },
};

function ring() {
  const c = getCtx();
  const s = SOUNDS[current.name] || SOUNDS.chime;
  if (c && c.state === 'running') s.play(c, c.currentTime + 0.02);
  if (current.name !== 'none' && navigator.vibrate) {
    try { navigator.vibrate([200, 120, 200]); } catch { /* not allowed yet */ }
  }
}

/** Remember the admin's choice (from the unread poll). */
export function setSound(sound) {
  if (!sound) return;
  current = { name: SOUNDS[sound.name] ? sound.name : 'chime', repeat: sound.repeat !== false && sound.repeat !== '0' };
}

/** Play a sound once, e.g. a preview in Settings. */
export function previewSound(name) {
  unlockAudio();
  const c = getCtx();
  if (!c) return;
  const go = () => (SOUNDS[name] || SOUNDS.chime).play(c, c.currentTime + 0.03);
  if (c.state === 'running') go();
  else c.resume().then(go).catch(() => {});
}

/** Start the alert: plays now, then every 8 s until stopAlarm() (or just once, if the admin chose that). */
export function startAlarm() {
  if (timer) return;
  unlockAudio();
  ring();
  if (current.repeat && current.name !== 'none') timer = setInterval(ring, 8000);
}

export function stopAlarm() {
  clearInterval(timer);
  timer = null;
  if (navigator.vibrate) {
    try { navigator.vibrate(0); } catch { /* ignore */ }
  }
}
