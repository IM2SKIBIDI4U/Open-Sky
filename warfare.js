// Aerial warfare over Open Sky Isle: enemy fighters, warships at sea, guns,
// missiles, smoke and fire. The flight model stays in game.js; this module only
// adds combat around it. Every mesh is built from code so it loads fast, and the
// models use metal and glass materials to sit in the same light as the aircraft.
import * as THREE from 'three';
import { mergeGeometries } from './merge-safe.js?v=2';
import { createOrdnance } from './aircraft-models.js?v=10';
import { bulletHoles } from './bullet-holes.js?v=3';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;
// Nose along +X: yaw = heading - 90 degrees, as the game measures heading from +Z.
const yawForHeading = (h) => h - Math.PI / 2;

function makeTexture(draw, size = 128) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  draw(canvas.getContext('2d'), size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const FIRE_TEXTURE = makeTexture((ctx, size) => {
  const half = size / 2;
  const g = ctx.createRadialGradient(half, half, 0, half, half, half);
  g.addColorStop(0, 'rgba(255,255,240,1)');
  g.addColorStop(0.25, 'rgba(255,214,120,0.95)');
  g.addColorStop(0.6, 'rgba(255,120,40,0.5)');
  g.addColorStop(1, 'rgba(120,30,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
});
const SMOKE_TEXTURE = makeTexture((ctx, size) => {
  const half = size / 2;
  const g = ctx.createRadialGradient(half, half, 0, half, half, half);
  g.addColorStop(0, 'rgba(255,255,255,0.85)');
  g.addColorStop(0.5, 'rgba(220,220,220,0.4)');
  g.addColorStop(1, 'rgba(180,180,180,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
});
const SPLASH_TEXTURE = makeTexture((ctx, size) => {
  const half = size / 2;
  const g = ctx.createRadialGradient(half, half, 0, half, half, half);
  g.addColorStop(0, 'rgba(255,255,255,0.9)');
  g.addColorStop(0.4, 'rgba(235,255,255,0.5)');
  g.addColorStop(1, 'rgba(210,245,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
});
// A tall, soft column of smoke for a burning ship. One sprite per ship reads
// as a real plume from the air for a single draw call.
const COLUMN_TEXTURE = makeTexture((ctx, size) => {
  ctx.clearRect(0, 0, size, size);
  // A dense base that thins out with height, then overlapping puffs on top.
  const body = ctx.createLinearGradient(0, size, 0, 0);
  body.addColorStop(0, 'rgba(255,255,255,0.62)');
  body.addColorStop(0.35, 'rgba(255,255,255,0.46)');
  body.addColorStop(0.75, 'rgba(255,255,255,0.22)');
  body.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.moveTo(size * 0.30, size);
  ctx.lineTo(size * 0.38, size * 0.08);
  ctx.lineTo(size * 0.62, size * 0.08);
  ctx.lineTo(size * 0.70, size);
  ctx.closePath();
  ctx.fill();
  let seed = 7331;
  const rand = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  for (let i = 0; i < 90; i++) {
    const x = size * (0.34 + rand() * 0.32) + (rand() - 0.5) * size * 0.24;
    const y = size * (0.06 + rand() * 0.88);
    const r = size * (0.08 + rand() * 0.16) * (1.15 - y / size * 0.4);
    const puff = ctx.createRadialGradient(x, y, 1, x, y, r);
    const fade = 1 - (y / size) * 0.5;
    puff.addColorStop(0, 'rgba(255,255,255,' + (0.34 * fade).toFixed(3) + ')');
    puff.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = puff;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
}, 128);

const WAKE_TEXTURE = makeTexture((ctx, size) => {
  // A long V of foam, drawn once and stretched behind each ship.
  ctx.clearRect(0, 0, size, size);
  const g = ctx.createLinearGradient(0, 0, 0, size);
  g.addColorStop(0, 'rgba(255,255,255,0.85)');
  g.addColorStop(0.55, 'rgba(230,248,255,0.28)');
  g.addColorStop(1, 'rgba(220,245,255,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(size * 0.5, 0);
  ctx.lineTo(size * 0.06, size);
  ctx.lineTo(size * 0.94, size);
  ctx.closePath();
  ctx.fill();
}, 128);

export function createWarfare(options) {
  const {
    scene,
    camera,
    getPlayer,
    getSites,
    waterHeightAt,
    isActive,
    isPaused,
    onPlayerDown,
    onPlayerHit,
    onHint,
    onComplete,
    playTone,
    simplifyModel,
    // Arena support: the remote aircraft belong to the game, not to this module,
    // so they arrive as 3D groups. A shot may lock and hit them; the arena layer
    // decides the damage, the score and the respawn. onWeaponFire reports every
    // shot that actually left the aircraft.
    getArenaTargets,
    onWeaponFire
  } = options;

  // Phones have no keyboard or mouse: the combat text names the touch buttons.
  const usesTouch = () => typeof document !== 'undefined' && document.body.classList.contains('touch-device');

  const root = new THREE.Group();
  root.name = 'war_zone';
  scene.add(root);

  const state = {
    hull: 100,
    gunAmmo: 640,
    missileAmmo: 6,
    kills: 0,
    shipsSunk: 0,
    fightersDown: 0,
    lock: null,
    alert: 0,
    missileCooldown: 0,
    missileRegen: 0,
    gunCooldown: 0,
    gunHeld: false,
    flares: 6,
    flareCooldown: 0,
    flareRegen: 0,
    pvp: false,
    hitFlash: 0,
    started: false,
    banner: 0,
    ghost: 0
  };

  const ships = [];
  const enemies = [];
  const missiles = [];
  const enemyMissiles = [];
  const tracers = [];
  const particles = [];
  const wrecks = [];
  const temp = new THREE.Vector3();
  const temp2 = new THREE.Vector3();

  // --- shared materials -------------------------------------------------------
  const MAT = {
    navy: new THREE.MeshStandardMaterial({ color: 0x7d8a93, roughness: 0.62, metalness: 0.25 }),
    navyDark: new THREE.MeshStandardMaterial({ color: 0x5d6870, roughness: 0.66, metalness: 0.22 }),
    deck: new THREE.MeshStandardMaterial({ color: 0x3f474c, roughness: 0.9, metalness: 0.08 }),
    deckLine: new THREE.MeshStandardMaterial({ color: 0xd9dedf, roughness: 0.8, metalness: 0.02 }),
    hullRed: new THREE.MeshStandardMaterial({ color: 0x6d2723, roughness: 0.7, metalness: 0.15 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x0b1a24, roughness: 0.18, metalness: 0.6 }),
    steel: new THREE.MeshStandardMaterial({ color: 0x9aa5ac, roughness: 0.45, metalness: 0.4 }),
    jet: new THREE.MeshStandardMaterial({ color: 0x4c545a, roughness: 0.52, metalness: 0.28, side: THREE.DoubleSide }),
    jetDark: new THREE.MeshStandardMaterial({ color: 0x333b41, roughness: 0.55, metalness: 0.3 }),
    jetRed: new THREE.MeshStandardMaterial({ color: 0x9d2a22, roughness: 0.55, metalness: 0.2 }),
    canopy: new THREE.MeshStandardMaterial({ color: 0x182b33, roughness: 0.12, metalness: 0.75 }),
    flame: new THREE.MeshBasicMaterial({ color: 0xffb35c, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }),
    missile: new THREE.MeshStandardMaterial({ color: 0xd9dfdf, roughness: 0.45, metalness: 0.35 }),
    missileTip: new THREE.MeshStandardMaterial({ color: 0xb83a2c, roughness: 0.5, metalness: 0.2 }),
    tracer: new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }),
    enemyTracer: new THREE.MeshBasicMaterial({ color: 0xff8a5a, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }),
    wake: new THREE.MeshBasicMaterial({ map: WAKE_TEXTURE, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }),
    foam: new THREE.MeshBasicMaterial({ color: 0xdff6ff, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending })
  };

  // --- hull plan --------------------------------------------------------------
  function hullGeometry(length, beam, height) {
    const halfLength = length / 2;
    const halfBeam = beam / 2;
    const shape = new THREE.Shape();
    shape.moveTo(-halfLength, -halfBeam * 0.64);
    shape.lineTo(halfLength * 0.45, -halfBeam);
    shape.lineTo(halfLength * 0.78, -halfBeam * 0.62);
    shape.lineTo(halfLength, 0);
    shape.lineTo(halfLength * 0.78, halfBeam * 0.62);
    shape.lineTo(halfLength * 0.45, halfBeam);
    shape.lineTo(-halfLength, halfBeam * 0.64);
    shape.closePath();
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, steps: 1, curveSegments: 3 });
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(0, -height, 0);
    geometry.computeVertexNormals();
    return geometry;
  }

  // --- real models ------------------------------------------------------------
  // The fleet and the enemy jets are real GLB files at real size. "Aircraft
  // Carrier", "Guided Missile Destroyer" and "Multirole Fighter" by vinish.dev,
  // CC BY 4.0 (credited in the game settings).
  const MODEL_FILES = {
    carrier: './assets/models/ship-carrier.glb',
    destroyer: './assets/models/ship-destroyer.glb',
    fighter: './assets/models/fighter-jet.glb'
  };
  const modelLoader = new GLTFLoader();
  // The warship and fighter files use Draco mesh compression. The decoder ships
  // in vendor/draco/, so the models load even when a proxy blocks other hosts.
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath('./vendor/draco/');
  modelLoader.setDRACOLoader(dracoLoader);
  const modelCache = new Map();
  function loadModel(key) {
    if (!modelCache.has(key)) {
      modelCache.set(key, modelLoader.loadAsync(MODEL_FILES[key])
        .then((gltf) => gltf.scene)
        .catch((error) => {
          console.warn('Model unavailable; keeping the simple shape.', MODEL_FILES[key], error);
          return null;
        }));
    }
    return modelCache.get(key);
  }
  // Fit the file to the size the fight uses, hide the simple stand-in, and move
  // the wake or the burner glow across to the group that stays alive.
  function dressModel(group, key, { shell, length, beam, centerY = false }) {
    if (shell) shell.visible = false;
    loadModel(key).then((source) => {
      if (!source) { if (shell) shell.visible = true; return; }
      if (!group.parent) return;
      const model = source.clone(true);
      if (simplifyModel) simplifyModel(model, key);
      model.traverse((object) => {
        if (!object.isMesh) return;
        object.castShadow = false;
        object.receiveShadow = true;
        object.material = Array.isArray(object.material)
          ? object.material.map((entry) => entry.clone())
          : object.material.clone();
      });
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      let scale = length ? length / Math.max(size.z, 0.001) : 1;
      if (beam) scale = Math.min(scale, beam / Math.max(size.x, 0.001));
      model.scale.setScalar(scale);
      // The files run bow to stern along +Z; these groups fly along +X.
      model.rotation.y = Math.PI / 2;
      model.position.set(-center.z * scale, centerY ? -center.y * scale : 0, center.x * scale);
      model.name = 'real_model';
      group.add(model);
      group.userData.realModel = model;
      if (shell) {
        for (const child of [...shell.children]) {
          if (child.userData.keepWithGroup) group.add(child);
        }
        group.remove(shell);
        shell.traverse((object) => { if (object.isMesh) object.geometry?.dispose(); });
      }
    });
  }

  // Ships and fighters are built from many small parts. Merging the opaque
  // parts by material turns each model into a handful of draw calls, which is
  // what keeps a four-ship fleet cheap on the medium preset.
  function mergeStaticParts(group) {
    group.updateMatrixWorld(true);
    const buckets = new Map();
    const remove = [];
    group.traverse((object) => {
      if (!object.isMesh || object.material.transparent) return;
      const key = object.material.uuid;
      if (!buckets.has(key)) buckets.set(key, { material: object.material, geometries: [] });
      const geometry = object.geometry.clone();
      geometry.applyMatrix4(object.matrixWorld);
      buckets.get(key).geometries.push(geometry);
      remove.push(object);
    });
    for (const object of remove) object.parent?.remove(object);
    for (const { material, geometries } of buckets.values()) {
      const merged = mergeGeometries(geometries, false);
      if (merged) group.add(new THREE.Mesh(merged, material));
      for (const geometry of geometries) geometry.dispose();
    }
  }

  function box(w, h, d, material, x = 0, y = 0, z = 0) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    return mesh;
  }

  function cylinder(radius, height, material, x = 0, y = 0, z = 0, segments = 12) {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, segments), material);
    mesh.position.set(x, y, z);
    return mesh;
  }

  function buildDestroyer() {
    const group = new THREE.Group();
    // The simple shape is only a stand-in until the real model is in memory.
    const shell = new THREE.Group();
    shell.userData.codeShell = true;
    const length = 112, beam = 13, freeboard = 4.6;
    const hull = new THREE.Mesh(hullGeometry(length, beam, freeboard + 4.4), MAT.navy);
    shell.add(hull);
    const boot = new THREE.Mesh(hullGeometry(length + 0.2, beam + 0.2, 4.4), MAT.hullRed);
    boot.position.y = -freeboard;
    shell.add(boot);
    // Main deck and the raised forecastle give the hull a readable sheer line.
    const deck = box(length * 0.66, 0.28, beam * 0.82, MAT.deck, -length * 0.08, 0.16, 0);
    shell.add(deck);
    const forecastle = box(length * 0.2, 1.2, beam * 0.7, MAT.navyDark, length * 0.33, 0.5, 0);
    shell.add(forecastle);
    // Bridge block with a glass window band.
    shell.add(box(15, 8.5, 9.4, MAT.navy, 2, 4.5, 0));
    shell.add(box(15.3, 1.5, 9.7, MAT.glass, 2, 7.4, 0));
    shell.add(box(9, 2.6, 6.6, MAT.navyDark, 0, 9.2, 0));
    // Funnels with black caps.
    for (const x of [-12, -21]) {
      shell.add(cylinder(1.8, 5.4, MAT.navyDark, x, 7.2, 0));
      shell.add(cylinder(1.85, 0.7, MAT.jetDark, x, 10.1, 0));
    }
    // Radar mast, lattice look from three thin legs and a yardarm.
    for (const [x, z] of [[-2, 0], [-1.2, 1], [-1.2, -1]]) {
      const leg = cylinder(0.16, 14, MAT.steel, x, 14, z, 6);
      leg.rotation.z = (z === 0 ? 0 : (x < -1.5 ? 0.12 : -0.12));
      shell.add(leg);
    }
    shell.add(box(0.5, 0.4, 8, MAT.steel, -2, 19, 0));
    shell.add(box(0.7, 2.4, 0.9, MAT.navyDark, -2, 20.6, 0));
    // Two 5-inch turrets and one aft mount.
    const turret = (x, facing) => {
      const base = cylinder(2.6, 1.1, MAT.navyDark, x, 1.2, 0, 12);
      shell.add(base);
      shell.add(box(5.6, 2.2, 4.8, MAT.navy, x, 2.6, 0));
      const barrel = cylinder(0.3, 9, MAT.steel, x + facing * 6, 3.1, 0, 8);
      barrel.rotation.z = Math.PI / 2;
      shell.add(barrel);
      const brake = cylinder(0.42, 0.9, MAT.jetDark, x + facing * 10, 3.1, 0, 8);
      brake.rotation.z = Math.PI / 2;
      shell.add(brake);
    };
    turret(length * 0.34, 1);
    turret(-length * 0.36, -1);
    // Missile canisters amidships and a CIWS dome.
    shell.add(box(6.4, 2.2, 7.4, MAT.navyDark, -4, 3.0, 0));
    for (let i = 0; i < 3; i++) shell.add(box(1.2, 1.2, 6.8, MAT.jetDark, -6 + i * 2, 3.2, 0));
    shell.add(cylinder(1.5, 2.4, MAT.steel, 10, 2.0, 0, 12));
    // Ship's boats and rail posts along the deck edge.
    for (const side of [-1, 1]) {
      shell.add(box(6, 1.5, 2.2, MAT.navyDark, -6, 4.4, side * 4.6));
      for (let i = -3; i <= 3; i++) shell.add(cylinder(0.08, 1.4, MAT.steel, i * 12, 1.1, side * beam * 0.4, 5));
    }
    // Bow wake: one foam sheet that trails behind the hull.
    const wake = new THREE.Mesh(new THREE.PlaneGeometry(14, 90), MAT.wake);
    wake.rotation.x = -Math.PI / 2;
    wake.position.set(-66, 0.25, 0);
    wake.userData.keepWithGroup = true;
    shell.add(wake);
    const bowFoam = new THREE.Mesh(new THREE.PlaneGeometry(18, 22), MAT.foam);
    bowFoam.rotation.x = -Math.PI / 2;
    bowFoam.position.set(length * 0.4, 0.3, 0);
    bowFoam.userData.keepWithGroup = true;
    shell.add(bowFoam);
    // The fight uses the real hull size of the destroyer file.
    group.userData.hullLength = 154;
    group.userData.beam = 20;
    group.add(shell);
    mergeStaticParts(shell);
    dressModel(group, 'destroyer', { shell, length: 154, beam: 20 });
    return group;
  }

  function buildCarrier() {
    const group = new THREE.Group();
    const shell = new THREE.Group();
    shell.userData.codeShell = true;
    const length = 272, beam = 36, freeboard = 10;
    shell.add(new THREE.Mesh(hullGeometry(length, beam, freeboard + 6), MAT.navyDark));
    const boot = new THREE.Mesh(hullGeometry(length + 0.3, beam + 0.3, 6), MAT.hullRed);
    boot.position.y = -freeboard;
    shell.add(boot);
    // Flight deck: a wide slab with an angled landing strip, 8 m over the water.
    const deckY = 8;
    // Hangar walls fill the space between the hull top and the flight deck.
    shell.add(box(length * 0.9, deckY, beam * 1.35, MAT.navy, -6, deckY / 2, 3));
    shell.add(box(length * 0.96, 1.4, beam * 1.7, MAT.deck, -6, deckY, 3));
    // White deck-edge lines and the bow number.
    for (const side of [-1, 1]) shell.add(box(length * 0.9, 0.2, 0.8, MAT.deckLine, -6, deckY + 0.78, side * 29));
    const numberTexture = makeTexture((ctx, size) => {
      ctx.clearRect(0, 0, size, size);
      ctx.fillStyle = '#e8eef0';
      ctx.font = 'bold 96px Arial';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('76', size / 2, size / 2);
    }, 128);
    const number = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), new THREE.MeshBasicMaterial({ map: numberTexture, transparent: true }));
    number.rotation.x = -Math.PI / 2;
    number.position.set(length * 0.34, deckY + 0.82, 0);
    shell.add(number);
    const angled = box(150, 0.2, 6, MAT.deckLine, -24, deckY + 0.76, 5);
    angled.rotation.y = -0.09;
    shell.add(angled);
    // Dashed centreline.
    for (let i = -7; i <= 7; i++) {
      const dash = box(7, 0.24, 0.9, MAT.deckLine, i * 15, deckY + 0.78, -6);
      dash.rotation.y = -0.05;
      shell.add(dash);
    }
    // Island on the starboard side, with the bridge glass and a mast.
    shell.add(box(34, 17, 12, MAT.navy, -18, deckY + 8.6, 26));
    shell.add(box(34.3, 2.2, 12.3, MAT.glass, -18, deckY + 14, 26));
    shell.add(box(14, 8, 9, MAT.navyDark, -24, deckY + 19.6, 26));
    shell.add(cylinder(0.3, 20, MAT.steel, -30, deckY + 26.6, 26, 6));
    shell.add(box(0.5, 0.5, 10, MAT.steel, -30, deckY + 35.6, 26));
    for (const x of [-4, 4]) {
      shell.add(cylinder(2, 5.4, MAT.navyDark, x, deckY + 2.6, 26));
      shell.add(cylinder(2.05, 0.6, MAT.jetDark, x, deckY + 5.3, 26));
    }
    // Parked fighters on deck, small and dark against the markings.
    for (const [x, z, yaw] of [[70, -10, 0.2], [42, -12, -0.1], [-6, -14, 0.15], [18, 18, 0.5]]) {
      const jet = new THREE.Group();
      jet.add(box(11, 1.6, 1.8, MAT.jet, 0, 0, 0));
      const wing = box(4.4, 0.3, 8.6, MAT.jetDark, -1, 0, 0);
      jet.add(wing);
      jet.add(box(3.4, 0.3, 3.6, MAT.jetDark, -4.6, 0.2, 0));
      jet.add(box(3, 1.2, 1.4, MAT.canopy, 3.2, 1.0, 0));
      jet.position.set(x, deckY + 1.7, z);
      jet.rotation.y = yaw;
      shell.add(jet);
    }
    // A deck crane gives the flight deck a sense of scale.
    shell.add(cylinder(1.6, 2.8, MAT.steel, 40, deckY + 2, 24));
    // Wake as wide as the hull.
    const wake = new THREE.Mesh(new THREE.PlaneGeometry(30, 170), MAT.wake);
    wake.rotation.x = -Math.PI / 2;
    wake.position.set(-150, 0.25, 0);
    wake.userData.keepWithGroup = true;
    shell.add(wake);
    group.userData.hullLength = 326;
    group.userData.beam = 87;
    group.add(shell);
    mergeStaticParts(shell);
    dressModel(group, 'carrier', { shell, length: 326, beam: 87 });
    return group;
  }

  // --- enemy fighter ----------------------------------------------------------
  function buildFighter() {
    const group = new THREE.Group();
    const shell = new THREE.Group();
    shell.userData.codeShell = true;
    // Fuselage, nose and intakes.
    const body = cylinder(1.05, 13, MAT.jet, 0, 0, 0, 14);
    body.rotation.z = Math.PI / 2;
    shell.add(body);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(1.02, 4.6, 14), MAT.jetDark);
    nose.rotation.z = -Math.PI / 2;
    nose.position.x = 8.6;
    shell.add(nose);
    // Cockpit canopy sits just ahead of the wing root.
    const canopy = new THREE.Mesh(new THREE.SphereGeometry(1.15, 14, 10), MAT.canopy);
    canopy.scale.set(2.5, 0.8, 0.9);
    canopy.position.set(4.2, 1.0, 0);
    shell.add(canopy);
    // Delta wing, swept back from the root.
    const wingShape = new THREE.Shape();
    wingShape.moveTo(2.6, 0);
    wingShape.lineTo(-5.2, 0);
    wingShape.lineTo(-3.8, 6.2);
    wingShape.lineTo(-0.4, 6.2);
    wingShape.closePath();
    const wingGeo = new THREE.ExtrudeGeometry(wingShape, { depth: 0.26, bevelEnabled: false });
    wingGeo.rotateX(-Math.PI / 2);
    for (const side of [-1, 1]) {
      const wing = new THREE.Mesh(wingGeo, MAT.jet);
      wing.position.set(0, -0.2, side * 0.9);
      if (side < 0) wing.scale.z = -1;
      shell.add(wing);
      // Red band at each wing tip and a detailed 3D missile on the inboard rail.
      shell.add(box(2.2, 0.28, 1.1, MAT.jetRed, -3.2, 0, side * 6.2));
      const railMissile = createOrdnance('enemy');
      railMissile.scale.setScalar(0.95);
      railMissile.rotation.y = Math.PI / 2;
      railMissile.position.set(0.8, -0.85, side * 4.4);
      railMissile.traverse((c) => { if (c.userData && c.userData.missileFlame) c.visible = false; });
      shell.add(railMissile);
    }
    // Twin canted tails.
    for (const side of [-1, 1]) {
      const tail = box(3.6, 4.4, 0.24, MAT.jetDark, -4.6, 2.0, side * 1.6);
      tail.rotation.z = -0.38;
      tail.rotation.y = side * 0.32;
      shell.add(tail);
    }
    // Engine nozzles and afterburner cones.
    for (const side of [-1, 1]) {
      const nozzle = cylinder(0.78, 2.2, MAT.steel, -6.9, 0, side * 1.1, 12);
      nozzle.rotation.z = Math.PI / 2;
      shell.add(nozzle);
      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.62, 3.4, 10), MAT.flame);
      flame.rotation.z = Math.PI / 2;
      flame.position.set(-9.4, 0, side * 1.1);
      flame.userData.keepWithGroup = true;
      shell.add(flame);
      group.userData.flames = group.userData.flames || [];
      group.userData.flames.push(flame);
    }
    // Red star-ish roundel on the upper wing, made from a flat disc.
    for (const side of [-1, 1]) {
      const roundel = cylinder(0.9, 0.08, MAT.jetRed, -1.4, 0.05, side * 3.4, 12);
      shell.add(roundel);
    }
    group.add(shell);
    mergeStaticParts(shell);
    dressModel(group, 'fighter', { shell, length: 16.4, centerY: true });
    return group;
  }

  // --- effects ----------------------------------------------------------------
  function addParticle(position, velocity, life, size, grow, color, opacity, texture, additive) {
    const material = new THREE.SpriteMaterial({
      map: texture,
      color,
      transparent: true,
      opacity,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      fog: true
    });
    const sprite = new THREE.Sprite(material);
    sprite.position.copy(position);
    sprite.scale.setScalar(size);
    root.add(sprite);
    particles.push({ sprite, velocity: velocity.clone(), life, maxLife: life, size, grow, opacity });
    if (particles.length > 240) removeParticle(0);
  }

  function removeParticle(index) {
    const p = particles[index];
    if (!p) return;
    root.remove(p.sprite);
    p.sprite.material.dispose();
    particles.splice(index, 1);
  }

  function explosion(position, scale = 1, water = false) {
    if (water) {
      for (let i = 0; i < 10; i++) {
        const v = new THREE.Vector3((Math.random() - 0.5) * 16, 10 + Math.random() * 20, (Math.random() - 0.5) * 16);
        addParticle(position, v, 0.9 + Math.random() * 0.8, 6 * scale, 5, 0xdff6ff, 0.8, SPLASH_TEXTURE, true);
      }
      return;
    }
    for (let i = 0; i < 9; i++) {
      const v = new THREE.Vector3((Math.random() - 0.5) * 26, (Math.random() - 0.2) * 22, (Math.random() - 0.5) * 26);
      addParticle(position, v, 0.3 + Math.random() * 0.35, 10 * scale, 3.4, 0xffcf7a, 0.95, FIRE_TEXTURE, true);
    }
    for (let i = 0; i < 12; i++) {
      const v = new THREE.Vector3((Math.random() - 0.5) * 10, 3 + Math.random() * 11, (Math.random() - 0.5) * 10);
      addParticle(position, v, 1.8 + Math.random() * 2.4, 9 * scale, 4.2, 0x3b3b3c, 0.55, SMOKE_TEXTURE, false);
    }
    for (let i = 0; i < 7; i++) {
      const v = new THREE.Vector3((Math.random() - 0.5) * 34, 12 + Math.random() * 18, (Math.random() - 0.5) * 34);
      addParticle(position, v, 0.5 + Math.random() * 0.3, 3.4 * scale, 0.6, 0xfff1c4, 0.9, FIRE_TEXTURE, true);
    }
  }

  function smokePuff(position, strength = 1) {
    const v = new THREE.Vector3((Math.random() - 0.5) * 3, 2 + Math.random() * 3, (Math.random() - 0.5) * 3);
    addParticle(position, v, 1.6 + Math.random() * 1.6, 2.6 * strength, 3.2, 0x2f3133, 0.5, SMOKE_TEXTURE, false);
  }

  function tracer(origin, direction, distance, enemy = false) {
    const material = (enemy ? MAT.enemyTracer : MAT.tracer).clone();
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 7, 5), material);
    mesh.position.copy(origin);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.clone().normalize());
    root.add(mesh);
    tracers.push({ mesh, direction: direction.clone().normalize(), speed: 780, travelled: 0, distance, life: 0.5 });
  }

  // --- ships ------------------------------------------------------------------
  function findSeaSpots(anchor) {
    const sites = getSites ? getSites() : [];
    const found = [];
    for (let radius = 700; radius <= 2400 && found.length < 4; radius += 130) {
      for (let i = 0; i < 16 && found.length < 4; i++) {
        const angle = Math.PI * 0.62 + (i / 15) * Math.PI * 0.95;
        const x = anchor.x + Math.sin(angle) * radius;
        const z = anchor.z + Math.cos(angle) * radius;
        if (waterHeightAt(x, z) === null) continue;
        if (sites.some((site) => Math.hypot(site.x - x, site.z - z) < 320)) continue;
        if (found.some((spot) => Math.hypot(spot.x - x, spot.z - z) < 420)) continue;
        found.push({ x, z });
      }
    }
    return found;
  }

  function spawnShips() {
    const player = getPlayer();
    const anchor = player && player.rig ? player.rig.position : new THREE.Vector3(-20, 0, -213);
    const spots = findSeaSpots(anchor);
    const plan = [
      { builder: buildCarrier, name: 'CARRIER', hp: 520, speed: 4.2, size: 1.5 },
      { builder: buildDestroyer, name: 'DESTROYER', hp: 230, speed: 6.4, size: 1 },
      { builder: buildDestroyer, name: 'DESTROYER', hp: 230, speed: 6.0, size: 1 },
      { builder: buildDestroyer, name: 'DESTROYER', hp: 230, speed: 6.6, size: 1 }
    ];
    spots.forEach((spot, index) => {
      const spec = plan[index];
      const group = spec.builder();
      const water = waterHeightAt(spot.x, spot.z);
      const seaY = typeof water === 'number' ? water : 3.16;
      const heading = Math.PI * 0.5 + index * 0.7;
      group.position.set(spot.x, seaY, spot.z);
      group.rotation.y = yawForHeading(heading);
      group.name = 'warship_' + index;
      root.add(group);
      const ship = {
        group,
        name: spec.name,
        hp: spec.hp,
        maxHp: spec.hp,
        heading,
        speed: spec.speed,
        seaY,
        length: group.userData.hullLength,
        beam: group.userData.beam,
        sinking: false,
        sinkTime: 0,
        fireTimer: 0,
        smokeTimer: 0,
        phase: Math.random() * TAU,
        dead: false
      };
      group.traverse((object) => { if (object.isMesh) object.frustumCulled = true; });
      // Every ship leaves a tall, dark plume and a fire at the deck. This is
      // the look of a battle from the air: burning ships, not clean grey hulls.
      const carrier = spec.name === 'CARRIER';
      const plumeHeight = carrier ? 170 : 120;
      const plume = new THREE.Sprite(new THREE.SpriteMaterial({
        map: COLUMN_TEXTURE, color: 0x24272b, transparent: true, opacity: 0.72, depthWrite: false
      }));
      plume.name = 'burning_plume';
      plume.scale.set(carrier ? 58 : 36, plumeHeight, 1);
      plume.position.set(-group.userData.hullLength * 0.06, plumeHeight * 0.5 + (carrier ? 26 : 12), 0);
      group.add(plume);
      const fire = new THREE.Sprite(new THREE.SpriteMaterial({
        map: FIRE_TEXTURE, color: 0xffa257, transparent: true, opacity: 0.82, depthWrite: false, blending: THREE.AdditiveBlending
      }));
      fire.name = 'deck_fire';
      fire.scale.set(carrier ? 40 : 24, carrier ? 26 : 16, 1);
      fire.position.set(plume.position.x, carrier ? 22 : 9, 0);
      group.add(fire);
      ship.plume = plume;
      ship.fire = fire;
      ship.plumeBaseX = plume.position.x;
      ship.plumePhase = Math.random() * TAU;
      ship.plumeHeight = plumeHeight;
      ships.push(ship);
    });
  }

  function spawnEnemies() {
    const player = getPlayer();
    if (!player || !player.rig) return;
    const planes = [
      { angle: 0.4, distance: 1200, altitude: 260 },
      { angle: 1.5, distance: 1450, altitude: 330 },
      { angle: 2.6, distance: 1700, altitude: 240 },
      { angle: 3.9, distance: 1950, altitude: 380 },
      { angle: 5.3, distance: 2200, altitude: 300 }
    ];
    for (const spec of planes) {
      const group = buildFighter();
      const heading = player.heading + spec.angle;
      const x = player.rig.position.x + Math.sin(heading) * spec.distance;
      const z = player.rig.position.z + Math.cos(heading) * spec.distance;
      group.position.set(x, spec.altitude, z);
      group.rotation.y = yawForHeading(heading);
      group.name = 'enemy_fighter';
      root.add(group);
      enemies.push({
        group,
        hp: 60,
        maxHp: 60,
        heading,
        speed: 195,
        pitch: 0,
        roll: 0,
        fireTimer: 0.7 + Math.random() * 1.1,
        missileTimer: 14 + Math.random() * 10,
        waypoint: new THREE.Vector3(x, spec.altitude, z),
        alive: true,
        falling: false,
        fallVelocity: new THREE.Vector3(),
        phase: Math.random() * TAU,
        aggression: 0
      });
    }
  }

  // --- HUD --------------------------------------------------------------------
  let hud = null;
  let hudFields = {};
  // Set by ensureHud: stops the touch GUN button when its finger went away
  // without a pointerup (older iPads do this on slow frames).
  let releaseIfStale = null;
  function ensureHud() {
    if (hud) return;
    hud = document.createElement('div');
    hud.id = 'war-hud';
    hud.innerHTML =
      '<div class="war-strip">' +
        '<div class="war-hull"><span>HULL</span><div class="war-bar"><i id="war-hull-fill"></i></div><b id="war-hull">100</b></div>' +
        '<div class="war-stats">' +
          '<span>GUN <b id="war-gun">640</b></span>' +
          '<span>MSL <b id="war-msl">6</b></span>' +
          '<span>FLR <b id="war-flr">6</b></span>' +
          '<span>KILLS <b id="war-kills">0</b></span>' +
        '</div>' +
        '<div class="war-objective">SINK SHIPS <b id="war-ships">0/4</b> · DOWN FIGHTERS <b id="war-fighters">0/4</b></div>' +
      '</div>' +
      '<div class="war-lock hidden" id="war-lock"><i></i><span id="war-lock-range"></span></div>' +
      '<div class="war-alert" id="war-alert">DEPLOY FLARES · ' + (usesTouch() ? 'TAP FLR' : 'PRESS V') + '</div>' +
      '<div class="war-flash" id="war-flash"></div>' +
      '<div class="war-banner" id="war-banner">COMBAT AIR PATROL<small>' + (usesTouch() ? 'TAP GUN · MSL · FLR · SINK THE FLEET · DOWN THE FIGHTERS' : 'GUNS: LEFT CLICK OR J · MISSILES: RIGHT CLICK OR K · FLARES: V · SINK THE FLEET · DOWN THE FIGHTERS') + '</small></div>' +
      '<div class="war-touch"><button type="button" id="war-touch-gun">GUN</button><button type="button" id="war-touch-msl">MSL</button><button type="button" id="war-touch-flr">FLR</button></div>';
    // The HUD sits over the canvas, so only the buttons take mouse clicks.
    hud.style.pointerEvents = 'none';
    hud.querySelectorAll('button').forEach((button) => { button.style.pointerEvents = 'auto'; });
    document.body.appendChild(hud);
    hudFields = {
      hull: hud.querySelector('#war-hull'),
      hullFill: hud.querySelector('#war-hull-fill'),
      gun: hud.querySelector('#war-gun'),
      msl: hud.querySelector('#war-msl'),
      flr: hud.querySelector('#war-flr'),
      kills: hud.querySelector('#war-kills'),
      ships: hud.querySelector('#war-ships'),
      fighters: hud.querySelector('#war-fighters'),
      lock: hud.querySelector('#war-lock'),
      lockRange: hud.querySelector('#war-lock-range'),
      alert: hud.querySelector('#war-alert'),
      flash: hud.querySelector('#war-flash'),
      banner: hud.querySelector('#war-banner')
    };
    const gunButton = hud.querySelector('#war-touch-gun');
    const mslButton = hud.querySelector('#war-touch-msl');
    const flrButton = hud.querySelector('#war-touch-flr');
    // Each button captures its own finger, so holding GUN while tapping MSL
    // with a second finger keeps the guns going until the GUN finger lifts.
    let heldId = null;
    let heldAt = 0;
    const letGo = () => { heldId = null; state.gunHeld = false; };
    if (gunButton) {
      gunButton.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        heldId = event.pointerId;
        heldAt = performance.now();
        try { gunButton.setPointerCapture?.(event.pointerId); } catch { /* the button still works */ }
        state.gunHeld = true;
      });
      // The other fire buttons fire once per tap, so they must never repeat
      // fire while held on a slow device.
      for (const button of [mslButton, flrButton]) {
        if (!button) continue;
        let tapId = null;
        button.addEventListener('pointerdown', (event) => { tapId = event.pointerId; });
        for (const type of ['pointermove', 'pointerup', 'pointercancel', 'lostpointercapture', 'pointerleave']) {
          button.addEventListener(type, (event) => {
            if (tapId !== null && event.pointerId !== tapId) return;
            if (type === 'pointermove' && event.buttons !== 0) return;
            tapId = null;
          });
        }
      }
      const release = (event) => {
        event?.preventDefault?.();
        if (heldId !== null && event.pointerId !== heldId) return;
        heldAt = performance.now();
        // A finger on the glass sends a move every frame while it is down.
        // A move with no buttons set is the lift, even if pointerup was lost.
        if (event.type === 'pointermove' && event.buttons !== 0) return;
        letGo();
      };
      for (const type of ['pointermove', 'pointerup', 'pointercancel', 'lostpointercapture', 'pointerleave']) {
        gunButton.addEventListener(type, release);
      }
    }
    // Called once per frame from updateHud. When no move has been heard for a
    // while, the release event was lost on a slow device: stop the guns.
    releaseIfStale = () => {
      if (heldId !== null && performance.now() - heldAt > 450) letGo();
    };
    if (mslButton) mslButton.addEventListener('pointerdown', (event) => { event.preventDefault(); fireMissile(); });
    if (flrButton) flrButton.addEventListener('pointerdown', (event) => { event.preventDefault(); deployFlares(); });
  }

  function setText(node, text) {
    if (node && node.textContent !== text) node.textContent = text;
  }

  function updateHud(dt) {
    releaseIfStale?.();
    if (!hud) return;
    const player = getPlayer();
    const active = !!player && isActive();
    hud.classList.toggle('hidden', !active);
    if (!active) return;
    setText(hudFields.hull, String(Math.max(0, Math.round(state.hull))));
    hudFields.hullFill.style.width = clamp(state.hull, 0, 100) + '%';
    setText(hudFields.gun, String(state.gunAmmo));
    setText(hudFields.msl, String(state.missileAmmo));
    setText(hudFields.flr, String(state.flares));
    setText(hudFields.kills, String(state.kills));
    setText(hudFields.ships, state.shipsSunk + '/' + ships.length);
    setText(hudFields.fighters, String(state.fightersDown));
    // Target box over the locked contact, projected to the screen.
    const target = state.lock;
    if (target && !target.dead && player) {
      const point = target.group.position.clone();
      point.y += target.isShip ? 12 : 2;
      const screen = point.project(camera);
      if (screen.z < 1 && Math.abs(screen.x) < 1.15 && Math.abs(screen.y) < 1.15) {
        hudFields.lock.classList.remove('hidden');
        hudFields.lock.style.left = ((screen.x * 0.5 + 0.5) * innerWidth) + 'px';
        hudFields.lock.style.top = ((-screen.y * 0.5 + 0.5) * innerHeight) + 'px';
        const range = player.rig.position.distanceTo(target.group.position);
        setText(hudFields.lockRange, Math.round(range) + ' M');
        hudFields.lock.classList.toggle('ship', !!target.isShip);
      } else {
        hudFields.lock.classList.add('hidden');
      }
    } else {
      hudFields.lock.classList.add('hidden');
    }
    if (state.alert > 0) {
      state.alert = Math.max(0, state.alert - dt);
      hudFields.alert.classList.add('show');
    } else {
      hudFields.alert.classList.remove('show');
    }
    if (state.hitFlash > 0) {
      state.hitFlash = Math.max(0, state.hitFlash - dt);
      hudFields.flash.style.opacity = String(state.hitFlash * 0.9);
    } else {
      hudFields.flash.style.opacity = '0';
    }
    if (state.banner > 0) {
      state.banner -= dt;
      hudFields.banner.classList.add('show');
      if (state.banner <= 0) hudFields.banner.classList.remove('show');
    }
  }

  // --- weapons ----------------------------------------------------------------
  const WATER = 3.16;

  const UP = new THREE.Vector3(0, 1, 0);
  function forwardFromHeading(h) {
    return new THREE.Vector3(Math.sin(h), 0, Math.cos(h));
  }
  // The player rig is already posed by the flight model before this module
  // ticks, so its nose vector includes pitch and bank. Guns, locks and missiles
  // follow that real nose instead of firing flat along the compass heading.
  function flightForward(player) {
    const forward = new THREE.Vector3();
    if (player && player.rig) player.rig.getWorldDirection(forward);
    if (forward.lengthSq() < 0.01) {
      const heading = player?.heading || 0;
      forward.set(Math.sin(heading), 0, Math.cos(heading));
    }
    return forward.normalize();
  }
  function enemyForward(enemy) {
    return new THREE.Vector3(
      Math.sin(enemy.heading) * Math.cos(enemy.pitch),
      Math.sin(enemy.pitch),
      Math.cos(enemy.heading) * Math.cos(enemy.pitch)
    ).normalize();
  }

  // Remote pilots in an arena match. Only groups that are still in the scene
  // count, so a pilot who leaves the room stops being a lockable target.
  function arenaTargetGroups() {
    if (!getArenaTargets) return [];
    let list = [];
    try { list = getArenaTargets() || []; } catch { return []; }
    return list.filter((group) => group && group.isObject3D && group.visible !== false);
  }

  function nearestTarget(maxRange = 2600, maxAngle = 0.42) {
    const player = getPlayer();
    if (!player || !player.rig) return null;
    const origin = player.rig.position;
    const nose = flightForward(player);
    let best = null;
    let bestScore = Infinity;
    for (const enemy of enemies) {
      if (!enemy.alive) continue;
      const delta = enemy.group.position.clone().sub(origin);
      const range = delta.length();
      if (range > maxRange) continue;
      const angle = Math.acos(clamp(delta.normalize().dot(nose), -1, 1));
      if (angle > maxAngle) continue;
      const score = range + angle * 2400;
      if (score < bestScore) { bestScore = score; best = { ...enemy, isShip: false, range }; }
    }
    for (const ship of ships) {
      if (ship.dead) continue;
      const delta = ship.group.position.clone().sub(origin);
      const range = delta.length();
      if (range > maxRange) continue;
      const angle = Math.acos(clamp(delta.normalize().dot(nose), -1, 1));
      if (angle > maxAngle) continue;
      const score = range + angle * 2000 + 600;
      if (score < bestScore) { bestScore = score; best = { ...ship, isShip: true, range }; }
    }
    // A rival pilot is worth a lock like a fighter, and sits between the two
    // score weights so ships still win when both are in the cone.
    for (const group of arenaTargetGroups()) {
      const delta = group.position.clone().sub(origin);
      const range = delta.length();
      if (range > maxRange) continue;
      const angle = Math.acos(clamp(delta.normalize().dot(nose), -1, 1));
      if (angle > maxAngle) continue;
      const score = range + angle * 2200 + 200;
      if (score < bestScore) { bestScore = score; best = { group, alive: true, isArena: true, range }; }
    }
    return best;
  }

  function refreshLock() {
    if (state.lock) {
      const stillThere = state.lock.isArena
        ? !!(state.lock.alive && state.lock.group && state.lock.group.visible !== false)
        : state.lock.isShip
          ? ships.includes(state.lock) && !state.lock.dead
          : enemies.includes(state.lock) && state.lock.alive;
      if (stillThere) {
        const player = getPlayer();
        if (player && player.rig) {
          const delta = state.lock.group.position.clone().sub(player.rig.position);
          const range = delta.length();
          const angle = Math.acos(clamp(delta.normalize().dot(flightForward(player)), -1, 1));
          // A lock only holds while the target stays near the nose.
          if (range < 3000 && angle < 0.9) return;
        }
      }
    }
    const best = nearestTarget();
    state.lock = best ? (best.isShip ? best : best) : null;
    // nearestTarget copies enemy objects; keep the real reference for hit tracking.
    if (best) {
      const real = best.isShip ? ships.find((s) => s === best) || ships.find((s) => s.group === best.group) : enemies.find((e) => e.group === best.group);
      if (real) state.lock = real;
      state.lock.isShip = !!best.isShip;
    }
  }

  function damageEnemy(enemy, amount) {
    if (!enemy.alive) return;
    enemy.hp -= amount;
    if (enemy.hp <= 0) {
      enemy.alive = false;
      enemy.falling = true;
      state.kills++;
      state.fightersDown++;
      const p = enemy.group.position;
      explosion(p, 1.3);
      enemy.fallVelocity.set((Math.random() - 0.5) * 8, -6, (Math.random() - 0.5) * 8);
      if (playTone) playTone(180, 0.3, 'sawtooth', 0.05);
      refreshLock();
    }
  }

  function damageShip(ship, amount, at) {
    if (ship.dead) return;
    ship.hp -= amount;
    explosion(at || ship.group.position, 0.8, false);
    if (ship.hp <= 0) {
      ship.dead = true;
      ship.sinking = true;
      ship.sinkTime = 0;
      state.kills++;
      state.shipsSunk++;
      explosion(ship.group.position.clone().setY(ship.seaY + 8), 2.6);
      if (playTone) playTone(90, 0.7, 'sawtooth', 0.08);
      refreshLock();
    }
  }

  // --- hit test ---------------------------------------------------------------
  // Bullets and missiles test the real skin: every target group is raycast
  // against its visible opaque meshes, so a hit point always lies on a polygon
  // and the spark and the bullet hole sit exactly on the hull. There is no
  // bounding-sphere estimate for placement, so decals never float in mid-air.
  const hitRay = new THREE.Raycaster();
  const hitList = [];
  function faceNormal(hit, fallbackDir) {
    if (hit.face) return hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize();
    return fallbackDir.clone().negate();
  }
  function groupMeshes(group) {
    hitList.length = 0;
    if (!group) return hitList;
    group.traverse((o) => {
      if (!o.isMesh || !o.visible || (o.userData && o.userData.rpdDecal)) return;
      const m = o.material;
      if (m && m.transparent && m.opacity < 0.6) return;
      if (!o.geometry || !o.geometry.attributes || !o.geometry.attributes.position) return;
      hitList.push(o);
    });
    return hitList;
  }
  function hitTest(origin, direction, maxDistance) {
    const dir = direction.clone().normalize();
    hitRay.camera = camera;
    hitRay.set(origin, dir);
    hitRay.far = maxDistance;
    let best = null;
    const test = (tag, group) => {
      if (!group) return;
      // Loose bounding sphere first: only a cheap reject, never a hit point.
      const box = new THREE.Box3().setFromObject(group);
      if (box.isEmpty()) return;
      const sphere = box.getBoundingSphere(new THREE.Sphere());
      sphere.radius += 1;
      if (!hitRay.ray.intersectsSphere(sphere)) return;
      const meshes = groupMeshes(group);
      if (!meshes.length) return;
      let hits;
      try { hits = hitRay.intersectObjects(meshes, false); } catch { return; }
      if (!hits.length) return;
      const h = hits[0];
      if (h.distance > maxDistance || (best && h.distance >= best.distance)) return;
      best = { ...tag, distance: h.distance, point: h.point.clone(), mesh: h.object, normal: faceNormal(h, dir) };
    };
    for (const enemy of enemies) {
      if (enemy.alive) test({ enemy }, enemy.group);
    }
    for (const ship of ships) {
      if (!ship.dead) test({ ship }, ship.group);
    }
    // Rival pilots take the visual hit (sparks, tracer stop). The arena layer
    // owns the shield and reports the kill, so no damage is applied here.
    for (const group of arenaTargetGroups()) test({ arena: group }, group);
    return best;
  }

  // Small bright sparks and a grey dust puff where a round strikes metal.
  function impactSparks(point, normal, scale = 1, dust = true) {
    const n = normal ? normal.clone().normalize() : new THREE.Vector3(0, 1, 0);
    const count = Math.max(2, Math.round(4 * scale));
    for (let i = 0; i < count; i++) {
      const v = n.clone().multiplyScalar(8 + Math.random() * 14).add(new THREE.Vector3((Math.random() - 0.5) * 16, (Math.random() - 0.5) * 16, (Math.random() - 0.5) * 16));
      addParticle(point.clone().addScaledVector(n, 0.15), v, 0.16 + Math.random() * 0.2, 0.55 + Math.random() * 0.5, 1.6, 0xffd27a, 0.95, FIRE_TEXTURE, true);
    }
    if (dust) addParticle(point.clone().addScaledVector(n, 0.2), n.clone().multiplyScalar(2.5), 0.55, 0.7, 1.8, 0x9a9a96, 0.4, SMOKE_TEXTURE, false);
  }

  function fireGuns() {
    if (state.gunCooldown > 0 || state.gunAmmo <= 0) return;
    const player = getPlayer();
    if (!player || !player.rig || !player.alive) return;
    state.gunCooldown = 0.07;
    state.gunAmmo--;
    const origin = player.rig.position.clone();
    const forward = flightForward(player);
    const right = new THREE.Vector3().crossVectors(UP, forward);
    if (right.lengthSq() < 0.01) right.set(1, 0, 0);
    right.normalize();
    const up = new THREE.Vector3().crossVectors(forward, right).normalize();
    // Both wing guns converge on a point 500 m ahead of the nose. The muzzles
    // sit at the wing roots, measured from the size of the aircraft.
    const halfLen = player.rig.userData.collisionHalfLength || 6;
    const halfWid = player.rig.userData.collisionHalfWidth || 4.5;
    const gunReach = Math.max(4, Math.min(16, halfLen * 0.7));
    const gunSide = Math.max(1.2, Math.min(9, halfWid * 0.32));
    const holeSize = Math.max(0.3, Math.min(1.1, halfLen * 2 / 60));
    const converge = origin.clone().addScaledVector(forward, 500);
    for (const side of [-1, 1]) {
      const muzzle = origin.clone().addScaledVector(forward, gunReach).addScaledVector(right, side * gunSide);
      muzzle.y += 0.3;
      const aim = converge.clone().sub(muzzle).normalize()
        .addScaledVector(right, (Math.random() - 0.5) * 0.012)
        .addScaledVector(up, (Math.random() - 0.5) * 0.012)
        .normalize();
      const hit = hitTest(muzzle, aim, 950);
      const end = hit ? hit.point : muzzle.clone().addScaledVector(aim, 950);
      tracer(muzzle, aim, muzzle.distanceTo(end));
      if (hit) {
        if (hit.enemy) damageEnemy(hit.enemy, 4);
        else if (hit.ship) damageShip(hit.ship, 3.4, hit.point);
        const normal = hit.normal || aim.clone().negate();
        if (hit.mesh) bulletHoles.add(hit.mesh, hit.point, normal, { kind: 'bullet', size: holeSize });
        impactSparks(hit.point, normal, 0.8);
      }
    }
    if (state.gunAmmo % 6 === 0 && playTone) playTone(220 + Math.random() * 40, 0.03, 'square', 0.015);
    if (onWeaponFire) onWeaponFire('gun');
  }

  // Detailed 3D missile from aircraft-models.js: ogive nose along +Z, warhead
  // band, clipped mid fins, tail control fins, motor nozzle and a live flame.
  function buildMissileMesh(kind = 'amraam') {
    const group = createOrdnance(kind);
    group.name = 'war_missile_' + kind;
    return group;
  }
  function pulseMissileFlame(group) {
    group.traverse((o) => {
      if (o.userData && o.userData.missileFlame) {
        const s = 0.82 + Math.random() * 0.5;
        o.scale.set(s, 1, s);
      }
    });
  }

  // Returns true when a missile left the rail, false when it could not fire
  // (cooldown, empty rack, no pilot or no lock) so callers can show feedback.
  function fireMissile() {
    if (state.missileCooldown > 0 || state.missileAmmo <= 0) return false;
    const player = getPlayer();
    if (!player || !player.rig || !player.alive) return false;
    refreshLock();
    const target = state.lock;
    if (!target) {
      if (onHint) onHint('NO LOCK · POINT THE NOSE AT A SHIP OR FIGHTER', 2400);
      return false;
    }
    state.missileCooldown = 0.9;
    state.missileAmmo--;
    const forward = flightForward(player);
    const halfLen = player.rig.userData.collisionHalfLength || 6;
    const origin = player.rig.position.clone().addScaledVector(forward, Math.max(4, Math.min(10, halfLen * 0.35)));
    origin.y -= 0.6;
    const group = buildMissileMesh('amraam');
    group.scale.setScalar(1.3);
    group.position.copy(origin);
    group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), forward);
    root.add(group);
    missiles.push({
      group,
      target,
      targetIsShip: !!target.isShip,
      direction: forward.clone(),
      speed: 260,
      life: 9,
      age: 0,
      smokeTimer: 0
    });
    if (playTone) playTone(520, 0.22, 'sawtooth', 0.04);
    if (onWeaponFire) onWeaponFire('missile');
    return true;
  }

  // Countermeasure: one press throws a burst of hot decoys behind the aircraft.
  // Any incoming guided missile that is not already too close loses the lock.
  // Returns true when a burst went out.
  function deployFlares() {
    if (!isActive() || isPaused()) return false;
    const player = getPlayer();
    if (!player || !player.rig || !player.alive) return false;
    if (state.flareCooldown > 0) return false;
    if (state.flares <= 0) {
      if (onHint) onHint('NO FLARES LEFT', 1400);
      return false;
    }
    state.flares--;
    state.flareCooldown = 0.8;
    const forward = flightForward(player);
    const right = new THREE.Vector3().crossVectors(UP, forward);
    if (right.lengthSq() < 0.01) right.set(1, 0, 0);
    right.normalize();
    const origin = player.rig.position.clone().addScaledVector(forward, -3);
    const decoyPoint = origin.clone().addScaledVector(forward, -16).addScaledVector(right, 34);
    for (let i = 0; i < 10; i++) {
      const velocity = forward.clone().multiplyScalar(-26 - Math.random() * 18)
        .addScaledVector(right, (Math.random() - 0.5) * 24)
        .add(new THREE.Vector3(0, (Math.random() - 0.5) * 16, 0));
      addParticle(origin.clone(), velocity, 0.8 + Math.random() * 0.5, 1.8, 1.5, 0xfff0a8, 0.95, FIRE_TEXTURE, true);
    }
    let decoyed = 0;
    for (const missile of enemyMissiles) {
      if (missile.decoyed) continue;
      const range = missile.group.position.distanceTo(origin);
      if (range > 80 && range < 1900) {
        missile.decoyed = true;
        missile.decoy = decoyPoint.clone();
        decoyed++;
      }
    }
    if (playTone) playTone(760, 0.14, 'square', 0.03);
    if (onHint) onHint(decoyed ? 'FLARES · MISSILE DECOYED' : 'FLARES DEPLOYED · ' + state.flares + ' LEFT', 1700);
    return true;
  }

  function hitPlayer(amount, holeKind = null) {
    if (state.hull <= 0) return;
    state.hull = Math.max(0, state.hull - amount);
    state.hitFlash = 1;
    // Real impact decals on the player aircraft: one hole per cannon hit, a
    // cluster for flak, a torn gash group for a missile strike.
    if (holeKind) {
      const p = getPlayer();
      if (p && p.rig) {
        try { bulletHoles.scatter(p.rig, holeKind === 'missile' ? 4 : holeKind === 'flak' ? 2 : 1, { kind: holeKind }); } catch { /* decals optional */ }
      }
    }
    if (onPlayerHit) onPlayerHit(amount, holeKind || 'bullet');
    if (state.hull <= 0) {
      if (onPlayerDown) onPlayerDown('SHOT DOWN OVER OPEN SKY ISLE');
    }
  }

  // --- enemy fire -------------------------------------------------------------
  function enemyFire(enemy) {
    const player = getPlayer();
    if (!player || !player.rig || !player.alive) return;
    const origin = enemy.group.position.clone().addScaledVector(enemyForward(enemy), 5);
    origin.y += 0.5;
    const leadTime = clamp(origin.distanceTo(player.rig.position) / 900, 0.15, 0.9);
    const lead = player.rig.position.clone().addScaledVector(flightForward(player), player.speed * leadTime);
    const direction = lead.sub(origin).normalize();
    tracer(origin, direction, 900, true);
    // Aggressive fighters: they hit more often and for more damage than before,
    // but a long-range shot still misses often so evasive flying pays off.
    const missChance = clamp(enemy.group.position.distanceTo(player.rig.position) / 2200, 0.4, 0.94);
    if (Math.random() < (1 - missChance) * 0.5) {
      hitPlayer(0.8 + Math.random() * 1.3, 'bullet');
      if (playTone) playTone(300 + Math.random() * 120, 0.05, 'square', 0.02);
      if (onHint && Math.random() < 0.16) onHint('HIT · EVADE · HULL ' + Math.round(state.hull) + '%', 1800);
    } else {
      // Near misses still shake the camera through the small splash sound.
      if (playTone) playTone(140 + Math.random() * 40, 0.04, 'sawtooth', 0.01);
    }
  }

  // --- per-frame updates ------------------------------------------------------
  function updateEnemy(enemy, index, dt) {
    if (!enemy.alive) return;
    const player = getPlayer();
    if (!player || !player.rig) return;
    const position = enemy.group.position;
    // Aggressive attack: fighters press the player as soon as they are within
    // 2.6 km, whether the player is airborne or still on the runway, and they
    // aim ahead of the target instead of at where it was.
    const toPlayer = player.rig.position.clone().sub(position);
    const range = toPlayer.length();
    let target;
    if (range < 2600) {
      target = player.rig.position.clone().addScaledVector(flightForward(player), player.speed * 0.3);
      enemy.aggression = 1;
    } else {
      enemy.aggression = 0;
      if (!enemy.waypoint || position.distanceTo(enemy.waypoint) < 120) {
        const angle = Math.random() * TAU;
        const patrol = getPlayer() && getPlayer().rig ? getPlayer().rig.position : position;
        enemy.waypoint = new THREE.Vector3(
          patrol.x + Math.sin(angle) * (700 + Math.random() * 600),
          220 + Math.random() * 240,
          patrol.z + Math.cos(angle) * (700 + Math.random() * 600)
        );
      }
      target = enemy.waypoint;
    }
    target = target.clone();
    target.y = Math.max(70, target.y);
    enemy.speed = lerp(enemy.speed, enemy.aggression ? 220 : 165, clamp(dt * 0.8, 0, 1));
    const desired = target.clone().sub(position);
    const desiredHeading = Math.atan2(desired.x, desired.z);
    let delta = ((desiredHeading - enemy.heading + Math.PI * 3) % TAU) - Math.PI;
    const turnRate = 0.85 + (enemy.aggression ? 0.8 : 0);
    enemy.heading += clamp(delta, -turnRate * dt, turnRate * dt);
    const desiredPitch = Math.atan2(desired.y, Math.hypot(desired.x, desired.z));
    enemy.pitch = lerp(enemy.pitch, clamp(desiredPitch, -0.5, 0.58), clamp(dt * 2.2, 0, 1));
    enemy.roll = lerp(enemy.roll, clamp(-delta * 1.7, -1.15, 1.15), clamp(dt * 3.2, 0, 1));
    position.x += Math.sin(enemy.heading) * Math.cos(enemy.pitch) * enemy.speed * dt;
    position.z += Math.cos(enemy.heading) * Math.cos(enemy.pitch) * enemy.speed * dt;
    position.y += Math.sin(enemy.pitch) * enemy.speed * dt;
    if (position.y < 45) position.y = 45;
    // Yaw first, then pitch about the lateral axis, then bank about the nose.
    enemy.group.rotation.set(0, yawForHeading(enemy.heading), 0);
    enemy.group.rotateZ(enemy.pitch);
    enemy.group.rotateX(enemy.roll);
    // A thin contrail makes a distant fighter easy to spot against the sea.
    enemy.contrailTimer = (enemy.contrailTimer || 0) - dt;
    if (enemy.contrailTimer <= 0) {
      enemy.contrailTimer = 0.12;
      const tail = enemy.group.position.clone().addScaledVector(forwardFromHeading(enemy.heading), -8);
      addParticle(tail, new THREE.Vector3(0, 0.4, 0), 1.5, 1.1, 2.4, 0xe6eef2, 0.2, SMOKE_TEXTURE, false);
    }
    // Bank and burners keep the silhouette alive.
    if (enemy.group.userData.flames) {
      const flicker = 0.8 + Math.random() * 0.6;
      for (const flame of enemy.group.userData.flames) flame.scale.set(flicker, flicker, flicker);
    }
    // Fire when the nose is near the target. A longer gun range, a wider cone
    // and a faster burst make the fighters far more dangerous. A ghost-cloaked
    // player cannot be shot at or locked, and neither can a downed player.
    enemy.fireTimer -= dt;
    const aimAngle = Math.abs(((Math.atan2(toPlayer.x, toPlayer.z) - enemy.heading + Math.PI * 3) % TAU) - Math.PI);
    const ghosted = (state.ghost || 0) > 0;
    if (!ghosted && range < 1150 && aimAngle < 0.28 && enemy.fireTimer <= 0 && player.alive) {
      enemy.fireTimer = 0.5 + Math.random() * 0.55;
      enemyFire(enemy);
    }
    // Two guided missiles may be in the air at once and the launchers reload
    // quickly. They are real guided projectiles: a flare, a hard break or an
    // ability decoy can still defeat them.
    enemy.missileTimer -= dt;
    if (!ghosted && range < 1900 && enemy.missileTimer <= 0 && enemyMissiles.length < 2 && player.alive) {
      enemy.missileTimer = 13 + Math.random() * 9;
      launchEnemyMissile(enemy, player);
    }
  }

  function launchEnemyMissile(enemy, player) {
    const forward = enemyForward(enemy);
    const origin = enemy.group.position.clone().addScaledVector(forward, 5);
    const aim = player.rig.position.clone().addScaledVector(flightForward(player), player.speed * 0.35);
    const direction = aim.sub(origin).normalize();
    const group = buildMissileMesh('enemy');
    group.scale.setScalar(1.5);
    group.position.copy(origin);
    group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction);
    root.add(group);
    enemyMissiles.push({
      group,
      direction,
      speed: 185,
      turn: 0.85,
      life: 8.5,
      age: 0,
      smokeTimer: 0,
      decoyed: false,
      decoy: null
    });
    // Big, clear callout: the pilot is told to deploy flares the moment a
    // missile leaves a fighter. The RPD HUD keeps the warning on screen until
    // the missile is decoyed, hits, or runs out of fuel.
    state.alert = 4.2;
    if (onHint) onHint(usesTouch() ? 'DEPLOY FLARES · MISSILE INCOMING · TAP FLR' : 'DEPLOY FLARES · MISSILE INCOMING · PRESS V', 3600);
    if (playTone) playTone(880, 0.25, 'square', 0.03);
  }

  function updateEnemyMissiles(dt) {
    const player = getPlayer();
    if (!player || !player.rig) return;
    for (let i = enemyMissiles.length - 1; i >= 0; i--) {
      const missile = enemyMissiles[i];
      const pos = missile.group.position;
      let remove = false;
      if (!player.alive) {
        remove = true;
      } else {
        missile.age += dt;
        missile.life -= dt;
        let desired;
        if (missile.decoyed && missile.decoy) {
          desired = missile.decoy.clone().sub(pos).normalize();
        } else {
          const aim = player.rig.position.clone();
          aim.y += 0.4;
          desired = aim.sub(pos).normalize();
        }
        const angle = missile.direction.angleTo(desired);
        if (angle > 0.001) {
          const axis = new THREE.Vector3().crossVectors(missile.direction, desired);
          if (axis.lengthSq() > 1e-6) {
            axis.normalize();
            missile.direction.applyAxisAngle(axis, Math.min(angle, missile.turn * dt));
          }
        }
        missile.speed = Math.min(310, missile.speed + 140 * dt);
        pos.addScaledVector(missile.direction, missile.speed * dt);
        missile.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), missile.direction);
        pulseMissileFlame(missile.group);
        missile.smokeTimer -= dt;
        if (missile.smokeTimer <= 0) {
          missile.smokeTimer = 0.05;
          smokePuff(pos, 0.9);
          if (Math.random() < 0.4) {
            addParticle(pos, new THREE.Vector3(0, 0, 0), 0.18, 1.8, 1.3, 0xffb35c, 0.9, FIRE_TEXTURE, true);
          }
        }
        const distance = pos.distanceTo(player.rig.position);
        if (!missile.decoyed && distance < 11) {
          hitPlayer(7 + Math.random() * 5, 'missile');
          explosion(pos, 2.2);
          if (onHint) onHint('MISSILE HIT · HULL ' + Math.round(state.hull) + '%', 2200);
          remove = true;
        } else if (missile.decoyed && missile.decoy && pos.distanceTo(missile.decoy) < 16) {
          explosion(pos, 1.2);
          remove = true;
        } else if (pos.y <= WATER + 0.5 || missile.life <= 0) {
          explosion(pos, 1.0, pos.y <= WATER + 1);
          remove = true;
        }
      }
      if (remove) {
        root.remove(missile.group);
        enemyMissiles.splice(i, 1);
      }
    }
    if (enemyMissiles.length) state.alert = Math.max(state.alert, 0.35);
  }

  function updateMissiles(dt) {
    for (let i = missiles.length - 1; i >= 0; i--) {
      const missile = missiles[i];
      missile.age += dt;
      missile.life -= dt;
      const target = missile.target;
      const alive = target && (missile.targetIsShip ? !target.dead : target.alive);
      if (alive) {
        const toTarget = target.group.position.clone().sub(missile.group.position);
        if (missile.targetIsShip) toTarget.y += 2;
        const desired = toTarget.normalize();
        const angle = missile.direction.angleTo(desired);
        if (angle > 0.001) {
          const axis = new THREE.Vector3().crossVectors(missile.direction, desired).normalize();
          const step = Math.min(angle, 2.4 * dt);
          missile.direction.applyAxisAngle(axis, step);
        }
      }
      missile.speed = Math.min(420, missile.speed + 160 * dt);
      missile.group.position.addScaledVector(missile.direction, missile.speed * dt);
      missile.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), missile.direction);
      pulseMissileFlame(missile.group);
      missile.smokeTimer -= dt;
      if (missile.smokeTimer <= 0) {
        missile.smokeTimer = 0.045;
        smokePuff(missile.group.position, 0.7);
        if (Math.random() < 0.35) {
          addParticle(missile.group.position, new THREE.Vector3(0, 0, 0), 0.18, 1.6, 1.2, 0xffc06a, 0.9, FIRE_TEXTURE, true);
        }
      }
      const hit = hitTest(missile.group.position, missile.direction, 14);
      const sea = missile.group.position.y <= WATER + 0.4;
      if (hit || sea || missile.life <= 0) {
        const point = hit ? hit.point : missile.group.position.clone();
        explosion(point, hit ? 2.4 : 1.2, sea && !hit);
        if (hit) {
          if (hit.enemy) damageEnemy(hit.enemy, 90);
          else if (hit.ship) damageShip(hit.ship, 150, point);
          const holeTarget = hit.enemy ? hit.enemy.group : hit.ship ? hit.ship.group : hit.arena;
          if (holeTarget) {
            try { bulletHoles.scatter(holeTarget, 3, { kind: 'missile' }); } catch { /* decals optional */ }
          }
          impactSparks(point, missile.direction.clone().negate(), 2.0, false);
        }
        root.remove(missile.group);
        missiles.splice(i, 1);
      }
    }
  }

  // Ships throw up flak when the pilot comes inside their air-defence ring.
  function shipFlak(dt) {
    const player = getPlayer();
    if (!player || !player.rig || player.grounded) return;
    state.flakTimer = (state.flakTimer || 0) - dt;
    if (state.flakTimer > 0) return;
    const near = ships.find((ship) => !ship.dead && ship.group.position.distanceTo(player.rig.position) < 900);
    if (!near) return;
    state.flakTimer = 1.5 + Math.random() * 1.7;
    const burst = player.rig.position.clone().add(new THREE.Vector3(
      (Math.random() - 0.5) * 130,
      20 + Math.random() * 70,
      (Math.random() - 0.5) * 130
    ));
    explosion(burst, 0.5);
    if (playTone) playTone(120, 0.08, 'square', 0.012);
    if (Math.random() < 0.07) hitPlayer(0.8, 'flak');
  }

  function updateShipSmoke(ship, dt) {
    if (!ship.plume) return;
    ship.plumePhase += dt * 0.4;
    const phase = ship.plumePhase;
    ship.plume.position.x = ship.plumeBaseX + Math.sin(phase) * 1.4;
    ship.plume.material.rotation = Math.sin(phase * 0.7) * 0.05;
    const fade = ship.sinking ? Math.max(0, 1 - ship.sinkTime / 14) : 1;
    ship.plume.material.opacity = (0.66 + Math.sin(phase * 2.1) * 0.07) * fade;
    ship.fire.material.opacity = (0.62 + Math.sin(phase * 7) * 0.22) * fade;
    const flicker = 0.85 + Math.sin(phase * 9) * 0.15;
    ship.fire.scale.set((ship.name === 'CARRIER' ? 40 : 24) * flicker, (ship.name === 'CARRIER' ? 26 : 16) * flicker, 1);
  }

  function updateShips(dt) {
    for (const ship of ships) {
      if (ship.dead && !ship.sinking) continue;
      updateShipSmoke(ship, dt);
      if (ship.sinking) {
        ship.sinkTime += dt;
        ship.group.position.y -= 1.6 * dt;
        ship.group.rotation.z += 0.035 * dt;
        ship.group.rotation.x += 0.012 * dt;
        ship.fireTimer -= dt;
        if (ship.fireTimer <= 0) {
          ship.fireTimer = 0.7;
          explosion(ship.group.position.clone().add(new THREE.Vector3((Math.random() - 0.5) * 40, 6, (Math.random() - 0.5) * 10)), 0.8);
        }
        if (ship.sinkTime > 14) {
          root.remove(ship.group);
          ship.sinking = false;
        }
        continue;
      }
      // Slow patrol with a gentle swell.
      ship.group.position.x += Math.sin(ship.heading) * ship.speed * dt;
      ship.group.position.z += Math.cos(ship.heading) * ship.speed * dt;
      ship.phase += dt * 0.7;
      ship.group.rotation.z = Math.sin(ship.phase) * 0.02;
      ship.group.rotation.x = Math.sin(ship.phase * 0.7 + 1) * 0.012;
      if (ship.hp < ship.maxHp * 0.5) {
        ship.smokeTimer -= dt;
        if (ship.smokeTimer <= 0) {
          ship.smokeTimer = 0.25;
          smokePuff(ship.group.position.clone().add(new THREE.Vector3((Math.random() - 0.5) * ship.length * 0.3, 8, 0)), 1.6);
          if (ship.hp < ship.maxHp * 0.25) {
            addParticle(ship.group.position.clone().add(new THREE.Vector3((Math.random() - 0.5) * 12, 6, 0)), new THREE.Vector3(0, 3, 0), 0.4, 5, 2, 0xff9a45, 0.85, FIRE_TEXTURE, true);
          }
        }
      }
    }
  }

  function updateEffects(dt) {
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= dt;
      p.sprite.position.addScaledVector(p.velocity, dt);
      p.velocity.y += (p.sprite.material.blending === THREE.AdditiveBlending ? 4 : 2.5) * dt;
      p.velocity.multiplyScalar(1 - Math.min(0.6, dt * 0.6));
      const k = clamp(p.life / p.maxLife, 0, 1);
      p.sprite.material.opacity = p.opacity * k;
      p.sprite.scale.addScalar(p.grow * dt);
      if (p.life <= 0) {
        root.remove(p.sprite);
        p.sprite.material.dispose();
        particles.splice(i, 1);
      }
    }
    for (let i = tracers.length - 1; i >= 0; i--) {
      const t = tracers[i];
      t.life -= dt;
      const step = Math.min(t.speed * dt, t.distance - t.travelled);
      t.mesh.position.addScaledVector(t.direction, step);
      t.travelled += step;
      t.mesh.material.opacity = clamp(t.life * 4, 0, 1);
      if (t.life <= 0 || t.travelled >= t.distance) {
        root.remove(t.mesh);
        t.mesh.geometry.dispose();
        t.mesh.material.dispose();
        tracers.splice(i, 1);
      }
    }
    for (let i = wrecks.length - 1; i >= 0; i--) {
      const wreck = wrecks[i];
      wreck.life -= dt;
      wreck.velocity.y -= 9.8 * dt;
      wreck.group.position.addScaledVector(wreck.velocity, dt);
      wreck.group.rotation.x += wreck.spin.x * dt;
      wreck.group.rotation.z += wreck.spin.z * dt;
      wreck.smokeTimer -= dt;
      if (wreck.smokeTimer <= 0) {
        wreck.smokeTimer = 0.08;
        smokePuff(wreck.group.position, 1.1);
        addParticle(wreck.group.position, new THREE.Vector3(0, 1, 0), 0.25, 3, 1.6, 0xffa04a, 0.8, FIRE_TEXTURE, true);
      }
      if (wreck.group.position.y < WATER + 0.5 || wreck.life <= 0) {
        explosion(wreck.group.position, 0.8, wreck.group.position.y <= WATER + 1);
        root.remove(wreck.group);
        wrecks.splice(i, 1);
      }
    }
  }

  function updateFallingEnemies(dt) {
    for (let i = enemies.length - 1; i >= 0; i--) {
      const enemy = enemies[i];
      if (enemy.alive) continue;
      if (!enemy.falling) {
        if (enemies.filter((e) => !e.alive).length) {
          // Already sunk or removed.
        }
        continue;
      }
      enemy.group.position.addScaledVector(enemy.fallVelocity, dt);
      enemy.fallVelocity.y -= 8 * dt;
      enemy.group.rotation.z += dt * (0.4 + i * 0.1);
      enemy.group.rotation.x += dt * 0.25;
      if (Math.random() < dt * 22) smokePuff(enemy.group.position, 0.8);
      if (enemy.group.position.y <= WATER + 0.4) {
        explosion(enemy.group.position, 1.1, true);
        root.remove(enemy.group);
        enemy.falling = false;
        enemies.splice(i, 1);
      }
    }
  }

  function respawnEnemies(dt) {
    const alive = enemies.filter((e) => e.alive).length;
    if (alive >= 4) return;
    state.respawnTimer = (state.respawnTimer || 0) - dt;
    if (state.respawnTimer > 0) return;
    state.respawnTimer = 14;
    const player = getPlayer();
    if (!player || !player.rig) return;
    const group = buildFighter();
    const angle = Math.random() * TAU;
    const distance = 1400 + Math.random() * 600;
    const heading = player.heading + angle;
    const altitude = clamp((player.rig.position.y || 200) + (Math.random() - 0.5) * 200, 160, 480);
    group.position.set(
      player.rig.position.x + Math.sin(heading) * distance,
      altitude,
      player.rig.position.z + Math.cos(heading) * distance
    );
    group.rotation.y = yawForHeading(heading);
    root.add(group);
    enemies.push({
      group,
      hp: 64,
      maxHp: 64,
      heading,
      speed: 200,
      pitch: 0,
      roll: 0,
      fireTimer: 0.8,
      missileTimer: 10 + Math.random() * 8,
      waypoint: group.position.clone(),
      alive: true,
      falling: false,
      fallVelocity: new THREE.Vector3(),
      phase: Math.random() * TAU,
      aggression: 0
    });
  }

  // --- input ------------------------------------------------------------------
  const onKeyDown = (event) => {
    if (!isActive() || isPaused()) return;
    if (event.repeat) return;
    const key = event.key.toLowerCase();
    if (key === 'j') { state.gunHeld = true; return; }
    if (key === 'k') { fireMissile(); return; }
    if (key === 'v') { deployFlares(); return; }
  };
  const onKeyUp = (event) => {
    if (event.key.toLowerCase() === 'j') state.gunHeld = false;
  };
  // Only a real mouse fires from the canvas. A finger on the screen must not
  // shoot guns: on a phone every tap used to start a burst of fire.
  const onMouseDown = (event) => {
    if (!isActive() || isPaused()) return;
    if (event.pointerType !== 'mouse') return;
    if (event.target !== document.getElementById('game-canvas')) return;
    if (event.button === 0) state.gunHeld = true;
    if (event.button === 2) fireMissile();
  };
  const onMouseUp = (event) => {
    if (event.pointerType !== 'mouse') return;
    if (event.button === 0) state.gunHeld = false;
  };
  const onContext = (event) => {
    if (event.target === document.getElementById('game-canvas')) event.preventDefault();
  };
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  document.addEventListener('pointerdown', onMouseDown);
  document.addEventListener('pointerup', onMouseUp);
  document.addEventListener('contextmenu', onContext);

  // --- lifecycle --------------------------------------------------------------
  function start() {
    ensureHud();
    if (!state.started) {
      state.started = true;
      // An arena match has no scripted fleet: every opponent is a real pilot.
      if (!state.pvp) {
        spawnShips();
        spawnEnemies();
      }
      state.banner = 8;
      refreshLock();
      if (onHint) onHint(state.pvp
        ? (usesTouch() ? 'ARENA · TAP GUN · MSL · FLR · FIRST TO 5 KILLS' : 'ARENA · J OR LEFT CLICK GUNS · K OR RIGHT CLICK MISSILE · FIRST TO 5 KILLS')
        : (usesTouch() ? 'COMBAT PATROL · TAP GUN · MSL · FLR · SINK SHIPS · DOWN FIGHTERS' : 'COMBAT PATROL · LEFT CLICK GUNS · RIGHT CLICK MISSILE · SINK SHIPS · DOWN FIGHTERS'), 7000);
    } else {
      // Re-entering the cockpit: keep the war, refill the aircraft.
      state.hull = 100;
      state.hitFlash = 0;
      state.alert = 0;
      state.banner = 0;
      state.flares = 6;
      state.flareCooldown = 0;
      state.flareRegen = 0;
      refreshLock();
    }
  }

  function clearEnemyMissiles() {
    for (const missile of enemyMissiles) root.remove(missile.group);
    enemyMissiles.length = 0;
    state.alert = 0;
  }

  function resetPlayer() {
    state.hull = 100;
    state.hitFlash = 0;
    state.alert = 0;
    state.flares = 6;
    state.flareCooldown = 0;
    state.flareRegen = 0;
    state.rearming = false;
    state.missileService = 0;
    clearEnemyMissiles();
  }

  function update(dt) {
    if (!isActive()) {
      if (hud) hud.classList.add('hidden');
      return;
    }
    if (isPaused()) return;
    if (!state.started) start();
    const player = getPlayer();
    if (!player || !player.rig) return;
    state.gunCooldown = Math.max(0, state.gunCooldown - dt);
    state.missileCooldown = Math.max(0, state.missileCooldown - dt);
    state.flareCooldown = Math.max(0, state.flareCooldown - dt);
    state.ghost = Math.max(0, (state.ghost || 0) - dt);
    if (state.flares >= 6) state.flareRegen = 0;
    else {
      state.flareRegen += dt;
      if (state.flareRegen >= 11) {
        state.flareRegen = 0;
        state.flares++;
      }
    }
    if (state.missileAmmo >= 6) state.missileRegen = 0;
    else {
      state.missileRegen += dt;
      if (state.missileRegen >= 18) {
        state.missileRegen = 0;
        state.missileAmmo++;
      }
    }
    // Regenerate ammunition slowly so a long patrol cannot end in silence.
    if (state.gunAmmo < 640) state.gunAmmo = Math.min(640, state.gunAmmo + dt * 6);
    refreshLock();
    if (state.gunHeld && player.alive) fireGuns();
    for (let i = 0; i < enemies.length; i++) updateEnemy(enemies[i], i, dt);
    updateMissiles(dt);
    updateEnemyMissiles(dt);
    updateShips(dt);
    shipFlak(dt);
    updateFallingEnemies(dt);
    updateEffects(dt);
    if (!state.pvp) respawnEnemies(dt);
    // A damaged aircraft trails smoke, so the pilot can see the damage.
    if (state.hull < 45 && player.alive) {
      state.damageSmoke = (state.damageSmoke || 0) - dt;
      if (state.damageSmoke <= 0) {
        state.damageSmoke = 0.11;
        smokePuff(player.rig.position.clone().add(new THREE.Vector3(0, 0.4, 0)), 1.1);
      }
    }
    // Landing on a strip brings the ground crew out: repair, refill and rearm.
    // It gives the pilot a reason to land between fights instead of only crashing.
    const servicing = player.alive && player.grounded && player.site && Math.abs(player.speed) < 2.5;
    if (servicing) {
      const needsService = state.hull < 99.5 || state.gunAmmo < 639 || state.missileAmmo < 6 || state.flares < 6;
      if (needsService) {
        state.hull = Math.min(100, state.hull + 14 * dt);
        state.gunAmmo = Math.min(640, state.gunAmmo + 70 * dt);
        if (state.flares < 6) state.flareRegen += dt * 1.5;
        state.missileService = (state.missileService || 0) + dt;
        if (state.missileService >= 1.4 && state.missileAmmo < 6) {
          state.missileService = 0;
          state.missileAmmo++;
        }
        if (!state.rearming) {
          state.rearming = true;
          if (onHint) onHint('GROUND CREW · REPAIRING AND REARMING', 2200);
        }
      }
    } else {
      state.rearming = false;
      state.missileService = 0;
    }
    if (!state.complete && state.shipsSunk >= ships.length && state.fightersDown >= 4) {
      state.complete = true;
      state.banner = 7;
      if (onComplete) onComplete();
    }
    updateHud(dt);
  }

  // Switch the module between the scripted patrol and a pilot-versus-pilot
  // match. Clearing the scripted units is what makes the enemy readout in the
  // HUD mean real pilots instead of AI.
  function setPvp(active) {
    state.pvp = !!active;
    if (!state.pvp) return;
    for (const ship of ships) root.remove(ship.group);
    for (const enemy of enemies) root.remove(enemy.group);
    ships.length = 0;
    enemies.length = 0;
    clearEnemyMissiles();
    state.lock = null;
    state.hull = 100;
    state.complete = false;
    state.banner = 0;
  }

  function setActive(active) {
    if (active) start();
    if (hud) hud.classList.toggle('hidden', !active);
    if (!active) {
      state.gunHeld = false;
      state.lock = null;
    }
  }

  // Player ability support: GHOST hides the player from enemy fire and missile
  // locks for a few seconds; the decoy call pulls every guided missile in the
  // air onto a point off the player's wing.
  function setGhost(seconds) {
    state.ghost = Math.max(state.ghost || 0, Math.max(0, Number(seconds) || 0));
  }

  function decoyMissiles() {
    const player = getPlayer();
    if (!player || !player.rig) return 0;
    const forward = flightForward(player);
    const right = new THREE.Vector3(Math.cos(player.heading), 0, -Math.sin(player.heading));
    const point = player.rig.position.clone().addScaledVector(forward, 30).addScaledVector(right, 55).add(new THREE.Vector3(0, 12, 0));
    let count = 0;
    for (const missile of enemyMissiles) {
      if (missile.decoyed) continue;
      const range = missile.group.position.distanceTo(player.rig.position);
      if (range < 2200) {
        missile.decoyed = true;
        missile.decoy = point.clone();
        count++;
      }
    }
    return count;
  }

  function getStats() {
    return {
      hull: Math.round(state.hull),
      gunAmmo: Math.round(state.gunAmmo),
      missileAmmo: state.missileAmmo,
      flares: state.flares,
      kills: state.kills,
      shipsSunk: state.shipsSunk,
      fightersDown: state.fightersDown,
      enemyAlive: enemies.filter((e) => e.alive).length,
      shipsAlive: ships.filter((s) => !s.dead).length,
      lock: state.lock ? (state.lock.name || 'FIGHTER') : null,
      ghost: Math.max(0, state.ghost || 0),
      // Number of guided missiles still chasing the player. The HUD shows the
      // DEPLOY FLARES warning while this is above zero.
      incomingMissile: enemyMissiles.filter((m) => !m.decoyed).length
    };
  }

  return {
    update, setActive, setPvp, resetPlayer, getStats, state, ships, enemies, enemyMissiles, bulletHoles,
    setGhost, decoyMissiles,
    // Test hooks: the same calls the mouse and the K key make.
    fireGuns, fireMissile, deployFlares, launchEnemyMissile,
    setGunHeld: (held) => { state.gunHeld = !!held; }
  };
}
