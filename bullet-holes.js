// bullet-holes.js
// Realistic impact decals for aircraft skins and ships. Every hole is a small
// bent quad with a painted texture: a dark torn opening, a bright peeled-metal
// rim, soot halo and hairline cracks. Decals are children of the exact mesh
// that was hit, so they stick to the skin and travel with the part when it
// tears off. Holes are pooled per mesh so long dogfights stay cheap.
import * as THREE from 'three';

const DECAL_FLAG = 'rpdDecal';
const MAX_PER_TARGET = 14;
const worldPos = new THREE.Vector3();
const worldQuat = new THREE.Quaternion();
const worldScale = new THREE.Vector3();
const normalMatrix = new THREE.Matrix3();
const tmpV = new THREE.Vector3();

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a += 0x6D2B79F5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Paint one impact decal. `shell` draws a larger, ragged flak or cannon hole.
function paintImpact(seed, shell) {
  const size = 160;
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  const rand = mulberry(seed);
  const c = size / 2;
  const holeR = shell ? 0.3 : 0.21;
  const rimR = shell ? 0.56 : 0.4;
  const blob = (radius, wobble, spikes) => {
    const pts = [];
    const n = 30;
    const phase = rand() * Math.PI * 2;
    for (let i = 0; i < n; i++) {
      const a = phase + i / n * Math.PI * 2;
      let r = radius * (1 - wobble + rand() * wobble * 2);
      // A few long jagged petals of torn metal.
      for (let s = 0; s < spikes; s++) {
        const sa = phase + rand() * Math.PI * 2;
        let d = Math.abs(((a - sa + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
        r += radius * (0.22 + rand() * 0.2) * Math.exp(-d * d * 260);
      }
      pts.push([c + Math.cos(a) * r, c + Math.sin(a) * r]);
    }
    return pts;
  };
  const path = (pts) => {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
  };
  // 1. Soot and scorch halo.
  const soot = ctx.createRadialGradient(c, c, size * 0.1, c, c, size * 0.5);
  soot.addColorStop(0, shell ? 'rgba(18,14,10,0.62)' : 'rgba(18,16,14,0.42)');
  soot.addColorStop(0.45, 'rgba(22,18,14,0.22)');
  soot.addColorStop(1, 'rgba(20,18,16,0)');
  ctx.fillStyle = soot;
  ctx.fillRect(0, 0, size, size);
  // 2. Hairline cracks running out from the rim.
  ctx.strokeStyle = 'rgba(12,14,16,0.55)';
  ctx.lineWidth = 1.1;
  const cracks = shell ? 9 : 5;
  for (let i = 0; i < cracks; i++) {
    const a = rand() * Math.PI * 2;
    let r = size * rimR * 0.72;
    let x = c + Math.cos(a) * r, y = c + Math.sin(a) * r;
    ctx.beginPath(); ctx.moveTo(x, y);
    const steps = 3 + Math.floor(rand() * 3);
    let dir = a;
    for (let k = 0; k < steps; k++) {
      dir += (rand() - 0.5) * 0.7;
      const len = size * (0.035 + rand() * 0.06);
      x += Math.cos(dir) * len; y += Math.sin(dir) * len;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  // 3. Peeled metal rim: bright exposed skin with a soft highlight and shadow.
  const rimPts = blob(size * rimR, 0.16, shell ? 4 : 2);
  path(rimPts);
  const rimGrad = ctx.createLinearGradient(c - size * 0.35, c - size * 0.35, c + size * 0.35, c + size * 0.35);
  rimGrad.addColorStop(0, 'rgba(236,242,246,0.98)');
  rimGrad.addColorStop(0.38, 'rgba(170,182,190,0.95)');
  rimGrad.addColorStop(0.7, 'rgba(92,102,110,0.95)');
  rimGrad.addColorStop(1, 'rgba(46,52,58,0.95)');
  ctx.fillStyle = rimGrad;
  ctx.fill();
  ctx.strokeStyle = 'rgba(20,24,28,0.75)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // 4. Dark torn opening, with a deep inner shadow on the upper-left lip.
  const holePts = blob(size * holeR, 0.2, shell ? 4 : 2);
  path(holePts);
  const holeGrad = ctx.createRadialGradient(c - size * 0.05, c - size * 0.06, 1, c, c, size * holeR * 1.35);
  holeGrad.addColorStop(0, '#000000');
  holeGrad.addColorStop(0.72, '#05080b');
  holeGrad.addColorStop(1, '#1b2329');
  ctx.fillStyle = holeGrad;
  ctx.fill();
  // 5. Bright chipped edge along the lower-right lip of the hole.
  ctx.strokeStyle = 'rgba(255,255,255,0.4)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(c, c, size * rimR * 0.6, 0.15 * Math.PI, 0.62 * Math.PI);
  ctx.stroke();
  return cv;
}

// Bent decal quad: the centre sinks slightly along -Z (into the skin) so the
// impact reads as a dent when the sun grazes it.
function dentGeometry() {
  const g = new THREE.PlaneGeometry(1, 1, 4, 4);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i);
    const r2 = x * x + y * y;
    const z = -0.085 * Math.max(0, 1 - r2 * 2.6);
    p.setZ(i, z);
  }
  p.needsUpdate = true;
  g.computeVertexNormals();
  return g;
}

const decalGeo = dentGeometry();
const decalMats = [];
function buildMaterials() {
  const bulletSeeds = [1337, 4242, 9001, 2718];
  const shellSeeds = [5150, 8080];
  for (const s of bulletSeeds) decalMats.push({ shell: false, mat: decalMaterial(paintImpact(s, false)) });
  for (const s of shellSeeds) decalMats.push({ shell: true, mat: decalMaterial(paintImpact(s, true)) });
}
function decalMaterial(canvas) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.generateMipmaps = true;
  return new THREE.MeshStandardMaterial({
    map: tex, transparent: true, depthWrite: false, roughness: 0.72, metalness: 0.35,
    polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6, side: THREE.DoubleSide
  });
}

const pools = new WeakMap();
let totalHoles = 0;

function isDecalMesh(o) {
  let cur = o;
  while (cur) {
    if (cur.userData && cur.userData[DECAL_FLAG]) return true;
    cur = cur.parent;
  }
  return false;
}

// Add one hole to a target object (usually the Mesh that was hit). The point
// and normal are in world space; the decal is converted into the target's own
// space so it follows every movement and part detachment.
export function addBulletHole(target, point, normal, opts = {}) {
  if (!target || !point) return null;
  if (!decalMats.length) buildMaterials();
  const kind = opts.kind || 'bullet';
  const shell = kind === 'flak' || kind === 'cannon' || kind === 'missile' || kind === 'shell';
  target.updateWorldMatrix(true, true);
  const localPoint = target.worldToLocal(worldPos.copy(point).clone());
  normalMatrix.getNormalMatrix(target.matrixWorld).invert();
  const localNormal = tmpV.copy(normal || new THREE.Vector3(0, 1, 0)).applyMatrix3(normalMatrix);
  if (localNormal.lengthSq() < 1e-8) localNormal.set(0, 1, 0);
  localNormal.normalize();
  target.matrixWorld.decompose(tmpV, worldQuat, worldScale);
  const scaleAvg = Math.max(0.0001, (Math.abs(worldScale.x) + Math.abs(worldScale.y) + Math.abs(worldScale.z)) / 3);
  const baseWorld = opts.size ?? (kind === 'flak' || kind === 'missile' ? 0.62 + Math.random() * 0.36 : kind === 'cannon' ? 0.34 + Math.random() * 0.16 : 0.2 + Math.random() * 0.1);
  const localSize = baseWorld / scaleAvg;
  const variants = decalMats.filter((m) => m.shell === shell);
  const mat = variants[Math.floor(Math.random() * variants.length)].mat;
  const mesh = new THREE.Mesh(decalGeo, mat);
  mesh.userData[DECAL_FLAG] = true;
  mesh.name = 'bullet_hole';
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), localNormal);
  const spin = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.random() * Math.PI * 2);
  q.multiply(spin);
  // Lift the decal off the skin by a hair so it never sinks into the surface.
  mesh.position.copy(localPoint).addScaledVector(localNormal, localSize * 0.012);
  mesh.quaternion.copy(q);
  const size = localSize * (0.86 + Math.random() * 0.3);
  mesh.scale.set(size, size, size);
  mesh.updateMatrix();
  mesh.matrixAutoUpdate = false;
  mesh.frustumCulled = true;
  mesh.raycast = () => {};
  target.add(mesh);
  const pool = pools.get(target) || [];
  pool.push(mesh);
  pools.set(target, pool);
  totalHoles++;
  while (pool.length > MAX_PER_TARGET) {
    const old = pool.shift();
    if (old.parent) old.parent.remove(old);
    totalHoles--;
  }
  return mesh;
}

function randomUnit(out) {
  const z = Math.random() * 2 - 1;
  const a = Math.random() * Math.PI * 2;
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  return out.set(Math.cos(a) * r, z, Math.sin(a) * r);
}

const raycaster = new THREE.Raycaster();
const dirV = new THREE.Vector3();
const centreV = new THREE.Vector3();
const originV = new THREE.Vector3();
const sizeV = new THREE.Vector3();
const meshBox = new THREE.Box3();

// Throw `count` holes at random spots on a rig (aircraft, ship, vehicle). It
// raycasts the real skin first so every hole sits on a surface facing outward,
// and falls back to the bounding shape when a ray misses.
export function scatterBulletHoles(target, count = 3, opts = {}) {
  if (!target || count <= 0) return 0;
  target.updateWorldMatrix(true, true);
  const root = opts.root || target;
  root.updateWorldMatrix(true, true);
  const meshes = [];
  root.traverse((o) => {
    if (!o.isMesh || !o.visible || isDecalMesh(o)) return;
    const m = o.material;
    if (m && (m.transparent && m.opacity < 0.75)) return;
    if (!o.geometry || !o.geometry.attributes || !o.geometry.attributes.position) return;
    meshes.push(o);
  });
  if (!meshes.length) return 0;
  const box = new THREE.Box3().setFromObject(root);
  if (box.isEmpty()) return 0;
  box.getCenter(centreV);
  const radius = Math.max(0.4, box.getSize(sizeV).length() * 0.5);
  let placed = 0;
  const kind = opts.kind || 'bullet';
  for (let i = 0; i < count; i++) {
    let done = false;
    for (let attempt = 0; attempt < 7 && !done; attempt++) {
      // Pick a mesh that has real area (skip tiny lamps and probes).
      const mesh = meshes[Math.floor(Math.random() * meshes.length)];
      meshBox.setFromObject(mesh);
      if (meshBox.isEmpty()) continue;
      const span = meshBox.getSize(sizeV).length();
      if (span < (opts.minSpan ?? 0.6)) continue;
      meshBox.getCenter(centreV);
      randomUnit(dirV);
      originV.copy(centreV).addScaledVector(dirV, span * 0.62 + 0.4);
      raycaster.set(originV, dirV.clone().negate());
      raycaster.far = span * 1.6 + 1.2;
      let hits = null;
      try { hits = raycaster.intersectObject(mesh, false); } catch { hits = null; }
      if (hits && hits.length) {
        const h = hits[0];
        const wn = h.face ? h.face.normal.clone().transformDirection(mesh.matrixWorld) : dirV.clone().negate();
        addBulletHole(mesh, h.point, wn, { ...opts, kind });
        placed++;
        done = true;
      }
    }
    if (!done) {
      // Fallback: hug the bounding shape of the whole rig.
      box.getCenter(centreV);
      randomUnit(dirV);
      const p = centreV.clone().addScaledVector(dirV, radius * 0.9);
      addBulletHole(root, p, dirV.clone(), { ...opts, kind });
      placed++;
    }
  }
  return placed;
}

// Remove every hole from one target object.
export function clearBulletHoles(target) {
  if (!target) return 0;
  const pool = pools.get(target);
  if (!pool) return 0;
  for (const m of pool) { if (m.parent) m.parent.remove(m); }
  totalHoles = Math.max(0, totalHoles - pool.length);
  pools.delete(target);
  return pool.length;
}

export function bulletHoleStats() {
  return { total: totalHoles, materials: decalMats.length };
}

export const bulletHoles = {
  add: addBulletHole,
  scatter: scatterBulletHoles,
  clear: clearBulletHoles,
  stats: bulletHoleStats
};
export default bulletHoles;
