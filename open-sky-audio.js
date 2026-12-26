// Open Sky — game audio engine.
// One layered synth for every cue and a continuous engine wash. The engine owns
// its Web Audio state; game.js passes in small getters for the settings and the
// live flight numbers.

export function createAudioEngine({ isSoundEnabled, isBlocked, readFlightState }) {
let audioContext;
let engineOscillator;
let engineSubOscillator;
let engineNoiseSource;
let engineNoiseFilter;
let engineNoiseGain;
let engineGain;
let engineFilter;
let masterGain;
let audioNoiseBuffer;
// Game audio plays only when the player wants sound and the portal is not
// muting the game or playing a video ad.
function gameAudioAllowed() { return isSoundEnabled() && !isBlocked(); }
// One place to mute the whole engine: both the tone layer and the noise wash.
function silenceEngine() {
  if (!audioContext) return;
  try {
    engineGain?.gain.setTargetAtTime(0, audioContext.currentTime, 0.05);
    engineNoiseGain?.gain.setTargetAtTime(0, audioContext.currentTime, 0.05);
  } catch { /* the context may already be closed */ }
}
function applyGameAudio() {
  if (gameAudioAllowed()) {
    initAudio();
    if (audioContext && audioContext.state === 'suspended') audioContext.resume();
  } else silenceEngine();
}
function initAudio() {
if (!gameAudioAllowed() || audioContext) return;
const AudioClass = window.AudioContext || window.webkitAudioContext;
if (!AudioClass) return;
audioContext = new AudioClass();
// A master bus with gentle compression keeps layered sounds from clipping.
masterGain = audioContext.createGain();
masterGain.gain.value = 0.9;
const compressor = audioContext.createDynamicsCompressor();
compressor.threshold.value = -14;
compressor.knee.value = 18;
compressor.ratio.value = 5;
compressor.attack.value = 0.004;
compressor.release.value = 0.16;
masterGain.connect(compressor).connect(audioContext.destination);
// One shared noise buffer feeds the engine wash, gunfire and explosions.
const length = Math.floor(audioContext.sampleRate * 1.2);
audioNoiseBuffer = audioContext.createBuffer(1, length, audioContext.sampleRate);
const data = audioNoiseBuffer.getChannelData(0);
let brown = 0;
for (let i = 0; i < length; i++) {
  const white = Math.random() * 2 - 1;
  brown = brown * 0.55 + white * 0.45;
  data[i] = white * 0.65 + brown * 0.35;
}
// Engine: a sawtooth core and a soft sub oscillator through one low-pass
// filter, plus a band-passed noise layer for prop wash or jet hiss.
engineOscillator = audioContext.createOscillator();
engineOscillator.type = 'sawtooth';
engineSubOscillator = audioContext.createOscillator();
engineSubOscillator.type = 'triangle';
engineFilter = audioContext.createBiquadFilter();
engineFilter.type = 'lowpass';
engineFilter.frequency.value = 190;
engineFilter.Q.value = 0.9;
engineGain = audioContext.createGain();
engineGain.gain.value = 0;
engineOscillator.connect(engineFilter);
engineSubOscillator.connect(engineFilter);
engineFilter.connect(engineGain).connect(masterGain);
engineOscillator.start();
engineSubOscillator.start();
engineNoiseSource = audioContext.createBufferSource();
engineNoiseSource.buffer = audioNoiseBuffer;
engineNoiseSource.loop = true;
engineNoiseFilter = audioContext.createBiquadFilter();
engineNoiseFilter.type = 'bandpass';
engineNoiseFilter.frequency.value = 420;
engineNoiseFilter.Q.value = 0.7;
engineNoiseGain = audioContext.createGain();
engineNoiseGain.gain.value = 0;
engineNoiseSource.connect(engineNoiseFilter).connect(engineNoiseGain).connect(masterGain);
engineNoiseSource.start();
}
// Every cue goes through one layered synth: a filtered main tone, a quiet
// octave harmonic for body, an attack/decay envelope and, on low or long
// hits, a short filtered noise burst for punch.
function playTone(frequency, duration, type = 'sine', volume = 0.06) {
if (!gameAudioAllowed()) return;
initAudio();
if (!audioContext || !masterGain) return;
const now = audioContext.currentTime;
const freq = Math.max(20, Number(frequency) || 440);
const length = Math.max(0.02, Number(duration) || 0.1);
const level = Math.max(0.0005, Number(volume) || 0.05);
const filter = audioContext.createBiquadFilter();
filter.type = 'lowpass';
filter.frequency.setValueAtTime(Math.min(12000, Math.max(500, freq * 7)), now);
filter.frequency.exponentialRampToValueAtTime(Math.min(6000, Math.max(220, freq * 2.2)), now + length);
filter.Q.value = 0.8;
const envelope = audioContext.createGain();
envelope.gain.setValueAtTime(0.0001, now);
envelope.gain.linearRampToValueAtTime(level, now + Math.min(0.012, length * 0.25));
envelope.gain.exponentialRampToValueAtTime(0.0008, now + length);
filter.connect(envelope).connect(masterGain);
const main = audioContext.createOscillator();
main.type = type;
main.frequency.setValueAtTime(freq, now);
// Short tones pitch down slightly at the end, which reads as a strike or a beep.
if (type === 'sawtooth' || type === 'square') main.frequency.exponentialRampToValueAtTime(Math.max(24, freq * 0.86), now + length);
main.connect(filter);
main.start(now);
main.stop(now + length + 0.02);
// A quiet octave above adds a metallic shimmer without changing the note.
const upper = audioContext.createOscillator();
upper.type = 'sine';
upper.frequency.setValueAtTime(Math.min(9000, freq * 2), now);
const upperGain = audioContext.createGain();
upperGain.gain.setValueAtTime(level * 0.24, now);
upperGain.gain.exponentialRampToValueAtTime(0.0005, now + length * 0.8);
upper.connect(upperGain).connect(masterGain);
upper.start(now);
upper.stop(now + length + 0.02);
// Low or long hits get filtered noise: explosions, crashes, heavy impacts.
if (audioNoiseBuffer && (freq <= 240 || type === 'sawtooth')) {
  const burstLength = Math.min(length, 0.55);
  const burst = audioContext.createBufferSource();
  burst.buffer = audioNoiseBuffer;
  const burstFilter = audioContext.createBiquadFilter();
  burstFilter.type = 'bandpass';
  burstFilter.frequency.setValueAtTime(Math.min(2600, Math.max(180, freq * 5)), now);
  burstFilter.Q.value = 0.6;
  const burstGain = audioContext.createGain();
  burstGain.gain.setValueAtTime(level * (freq <= 200 ? 1.5 : 0.7), now);
  burstGain.gain.exponentialRampToValueAtTime(0.0005, now + burstLength);
  burst.connect(burstFilter).connect(burstGain).connect(masterGain);
  burst.start(now, Math.random() * 0.4, burstLength + 0.02);
}
}
function updateAudio() {
if (!audioContext || !engineOscillator) return;
if (!gameAudioAllowed()) {
  silenceEngine();
  return;
}
if (audioContext.state === 'suspended') audioContext.resume();
const now = audioContext.currentTime;
const state = readFlightState();
const { flightModeActive, jet, flightThrottle, planeTas, running, actualSpeed } = state;
if (flightModeActive) {
  // Prop RPM follows the throttle, not the airspeed: the note rises as the
  // engine spools up and only lightly with forward speed. Jets get a wider,
  // brighter whine and a louder hiss layer.
  const rpm = 0.2 + flightThrottle * 0.8;
  const base = (jet ? 58 : 44) + rpm * (jet ? 96 : 52) + Math.abs(planeTas) * 0.1;
  engineOscillator.frequency.setTargetAtTime(base, now, 0.12);
  engineSubOscillator?.frequency.setTargetAtTime(base * 0.5, now, 0.14);
  engineFilter.frequency.setTargetAtTime((jet ? 220 : 140) + rpm * (jet ? 720 : 260) + Math.abs(planeTas) * 1.8, now, 0.14);
  engineFilter.Q.setTargetAtTime(jet ? 1.6 : 0.8, now, 0.2);
  engineGain.gain.setTargetAtTime(running ? (jet ? 0.010 : 0.014) + flightThrottle * 0.02 : 0, now, 0.14);
  if (engineNoiseGain && engineNoiseFilter) {
    engineNoiseFilter.frequency.setTargetAtTime(jet ? 1900 + rpm * 2600 : 360 + rpm * 420, now, 0.15);
    engineNoiseFilter.Q.setTargetAtTime(jet ? 0.5 : 0.9, now, 0.2);
    engineNoiseGain.gain.setTargetAtTime(running ? (jet ? 0.012 + flightThrottle * 0.02 : 0.005 + rpm * 0.006) : 0, now, 0.15);
  }
  return;
}
engineOscillator.frequency.setTargetAtTime(46 + actualSpeed, now, 0.1);
engineSubOscillator?.frequency.setTargetAtTime(23 + actualSpeed * 0.5, now, 0.12);
engineFilter.frequency.setTargetAtTime(140 + actualSpeed * 1.4, now, 0.12);
engineGain.gain.setTargetAtTime(running ? 0.02 : 0, now, 0.12);
if (engineNoiseGain && engineNoiseFilter) {
  engineNoiseFilter.frequency.setTargetAtTime(340 + actualSpeed * 2.2, now, 0.12);
  engineNoiseGain.gain.setTargetAtTime(running ? 0.006 : 0, now, 0.12);
}
}

function resumeAudio() {
  if (audioContext && audioContext.state === 'suspended') audioContext.resume();
}
return { gameAudioAllowed, silenceEngine, applyGameAudio, initAudio, playTone, updateAudio, resumeAudio };
}
