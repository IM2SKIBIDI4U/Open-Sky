import * as THREE from 'three';

// Local +Z is forward in city mode; highway mode uses local -Z.
const modes = [
  { id: 'chase', label: 'CHASE', position: new THREE.Vector3(0, 4.0, -8.2), target: new THREE.Vector3(0, 1.1, 13), fov: 66, thirdPerson: true },
  { id: 'close', label: 'CLOSE', position: new THREE.Vector3(0, 2.35, -5.1), target: new THREE.Vector3(0, 1.0, 11), fov: 71, thirdPerson: true },
  { id: 'hood', label: 'HOOD', position: new THREE.Vector3(0, 1.55, 1.25), target: new THREE.Vector3(0, 1.35, 42), fov: 73 },
  { id: 'cockpit', label: 'COCKPIT', position: new THREE.Vector3(0, 1.16, 0.92), target: new THREE.Vector3(0, 1.05, 42), fov: 76 },
  { id: 'bumper', label: 'BUMPER', position: new THREE.Vector3(0, 0.62, 2.55), target: new THREE.Vector3(0, 0.68, 32), fov: 80 },
  { id: 'cinematic', label: 'CINEMA', position: new THREE.Vector3(7.4, 3.1, -6.0), target: new THREE.Vector3(0, 1.15, 9), fov: 52, thirdPerson: true },
  { id: 'overhead', label: 'OVERHEAD', position: new THREE.Vector3(0, 11, -5), target: new THREE.Vector3(0, 0, 8), fov: 62, thirdPerson: true },
];
// The flyable aircraft is about three times the size of a road car, so the car
// offsets put the chase camera inside the tail and the cockpit camera inside the
// fuselage. Flight views are measured from the aircraft itself: every distance
// below is a fraction of its length (or span, for the side view), so a light
// single, a twin and an airliner are all framed the same way.
const FLIGHT_VIEWS = {
  chase:     { back: 2.40, up: 0.46, ahead: 1.15, lookUp: 0.34, fov: 60 },
  close:     { back: 1.55, up: 0.34, ahead: 1.00, lookUp: 0.28, fov: 66 },
  cinematic: { back: 0.90, up: 0.55, side: 1.15, ahead: 0.90, lookUp: 0.30, fov: 42 },
  overhead:  { back: 0.80, up: 2.60, ahead: 0.40, lookUp: 0.00, fov: 56 }
};
let selected = 0;
const vehicleScale = new THREE.Vector3();
const CAMERA_REFERENCE_VEHICLE_SCALE = 0.448;
try {
  const saved = localStorage.getItem('tr-camera-mode');
  const index = modes.findIndex((mode) => mode.id === saved);
  if (index >= 0) selected = index;
} catch { /* Storage is optional. */ }

export function cameraModeCount() { return modes.length; }
export function currentCameraMode() { return modes[selected]; }

export function selectCameraMode(index) {
  const next = ((index % modes.length) + modes.length) % modes.length;
  if (next === selected) return;
  selected = next;
  persist();
}

export function cycleCameraMode() {
  selected = (selected + 1) % modes.length;
  persist();
}

function persist() {
  try { localStorage.setItem('tr-camera-mode', modes[selected].id); } catch { /* Storage is optional. */ }
  updateButton();
}

function updateButton() {
  const button = document.getElementById('camera-mode-button');
  if (button) {
    button.textContent = `CAM ${selected + 1}/${modes.length}: ${modes[selected].label} · C`;
    button.setAttribute('aria-label', `Camera mode ${selected + 1} of ${modes.length}: ${modes[selected].label}. Press C to change, or use the number keys.`);
  }
}

// Returns the preset's local-space camera position and look-at target for a
// vehicle. City rigs face local +Z, the legacy highway faces local -Z.
export function cameraLocalOffsets(vehicle, forwardSign = -1, options = {}) {
  const mode = modes[selected];
  const { scaleOffsets = true, offsetScale = 1 } = options;
  const position = mode.position.clone();
  const target = mode.target.clone();
  if (scaleOffsets && vehicle) {
    vehicle.getWorldScale(vehicleScale);
    const scaleCorrection = CAMERA_REFERENCE_VEHICLE_SCALE / Math.max(0.001, Math.abs(vehicleScale.x));
    position.multiplyScalar(scaleCorrection);
    target.multiplyScalar(scaleCorrection);
  }
  const distanceScale = mode.thirdPerson ? offsetScale : 1;
  position.multiplyScalar(distanceScale);
  target.multiplyScalar(distanceScale);
  position.z *= forwardSign;
  target.z *= forwardSign;
  return { mode, position, target };
}

// Flight camera. `size` gives the drawn aircraft's length and span in metres, so
// every view is framed from the aircraft itself instead of a car.
export function applyFlightCamera(camera, anchor, dt = 0, size = {}, options = {}) {
  if (!anchor) return;
  const mode = modes[selected];
  const length = Math.max(7, size.length || 12);
  const span = Math.max(6, size.span || length * 0.8);
  const phone = !!options.phone;
  const position = new THREE.Vector3();
  const target = new THREE.Vector3();
  let fov = mode.fov;
  if (mode.thirdPerson) {
    const view = FLIGHT_VIEWS[mode.id] || FLIGHT_VIEWS.chase;
    const room = phone ? 1.22 : 1;
    position.set(0, length * view.up + 0.9, -length * view.back * room);
    target.set(0, length * view.lookUp + 0.7, length * view.ahead);
    if (view.side) position.x = span * view.side * (phone ? 1.1 : 1);
    fov = view.fov;
  } else {
    // The eye sits ahead of the wing and above the cowling, measured from the
    // aircraft length so a light single and an airliner both look right.
    // The eye must sit ahead of the wing's leading edge: on a high wing the
    // wing root otherwise fills the top of the frame.
    const eyes = {
      cockpit: { up: 0.150, ahead: 0.31 },
      hood: { up: 0.170, ahead: 0.35 },
      bumper: { up: 0.100, ahead: 0.40 }
    }[mode.id] || { up: 0.150, ahead: 0.31 };
    position.set(0, length * eyes.up, length * eyes.ahead);
    target.set(0, length * (eyes.up - 0.01), length * 5);
  }
  const desiredPosition = anchor.localToWorld(position);
  const desiredTarget = anchor.localToWorld(target);
  const blend = dt > 0 ? 1 - Math.exp(-7 * dt) : 1;
  camera.position.lerp(desiredPosition, blend);
  camera.fov += (fov - camera.fov) * (dt > 0 ? 1 - Math.exp(-5 * dt) : 1);
  if (mode.id === 'overhead') camera.up.set(0, 0, -1);
  else camera.up.set(0, 1, 0);
  camera.lookAt(desiredTarget);
  camera.updateProjectionMatrix();
}

export function applyCameraMode(camera, vehicle, dt = 0, forwardSign = -1, options = {}) {
  if (!vehicle) return;
  const { mode, position, target } = cameraLocalOffsets(vehicle, forwardSign, options);
  const desiredPosition = vehicle.localToWorld(position);
  const desiredTarget = vehicle.localToWorld(target);
  // Flight uses a slightly lower aim point so the aircraft sits above the
  // bottom touch strip instead of being hidden behind it on the runway. First-
  // person views keep their own sight line.
  if (options.targetDrop && mode.thirdPerson) desiredTarget.y -= options.targetDrop;
  const blend = dt > 0 ? 1 - Math.exp(-8 * dt) : 1;
  camera.position.lerp(desiredPosition, blend);
  camera.fov += (mode.fov - camera.fov) * (dt > 0 ? 1 - Math.exp(-5 * dt) : 1);
  if (mode.id === 'overhead') camera.up.set(0, 0, -forwardSign);
  else camera.up.set(0, 1, 0);
  camera.lookAt(desiredTarget);
  camera.updateProjectionMatrix();
}

function install() {
  if (document.getElementById('camera-mode-button')) return;
  const button = document.createElement('button');
  button.id = 'camera-mode-button';
  button.type = 'button';
  button.className = 'glass';
  button.textContent = `CAM ${selected + 1}/${modes.length}: ${modes[selected].label} · C`;
  button.setAttribute('aria-label', `Camera mode ${selected + 1} of ${modes.length}: ${modes[selected].label}. Press C to change.`);
  Object.assign(button.style, {
    position: 'absolute', top: '86px', right: '22px', zIndex: '2',
    padding: '9px 12px', borderRadius: '20px', color: '#75e4ef',
    font: '700 10px "DM Sans", sans-serif', letterSpacing: '.08em',
    cursor: 'pointer', pointerEvents: 'auto'
  });
  document.getElementById('hud')?.append(button);
  button.addEventListener('click', cycleCameraMode);
  window.addEventListener('keydown', (event) => {
    if (event.target.matches('input, textarea, select, button')) return;
    const key = event.key.toLowerCase();
    if (key === 'c' && !event.repeat) { cycleCameraMode(); return; }
    const digit = Number(key);
    if (Number.isInteger(digit) && digit >= 1 && digit <= modes.length) selectCameraMode(digit - 1);
  });
  updateButton();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install, { once: true });
else install();
