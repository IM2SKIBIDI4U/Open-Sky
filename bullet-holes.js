// bullet-holes.js
// Realistic impact decals for aircraft skins and ships. Every hole is a small
// bent quad with a painted texture: a dark torn opening, a bright peeled-metal
// rim, soot halo and hairline cracks. A hole is placed on an exact triangle of
// the mesh that was hit and becomes a child of that mesh, so it always lies on
// the skin, faces the same way as the skin and travels with the part when it
// tears off. Holes are pooled per mesh so long dogfights stay cheap.
import * as THREE from 'three';

const DECAL_FLAG = 'rpdDecal';
const MAX_PER_TARGET = 14;
const FORWARD_Z = new THREE.Vector3(0, 0, 1);
const tmpPoint = new THREE.Vector3();
const tmpNormal = new THREE.Vector3();
const tmpVec = new THREE.Vector3();
const tmpScale = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
const triA = new THREE.Vector3();
const triB = new THREE.Vector3();
const triC = new THREE.Vector3();
const triE1 = new THREE.Vector3();
const triE2 = new THREE.Vector3();
const triPoint = new THREE.Vector3();
const triNormal = new THREE.Vector3();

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
    const z = 0.085 * Math.max(0, 1 - r2 * 2.6);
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
// and normal are in world space. The decal is built in world space (square,
// facing the normal, lifted a hair off the skin) and then converted into the
// target's own space with one matrix multiply, so it stays square and on the
// surface for any mesh scale, rotation or parent transform.
export function addBulletHole(target, point, normal, opts = {}) {
  if (!target || !point) return null;
  if (!decalMats.length) buildMaterials();
  const kind = opts.kind || 'bullet';
  const shell = kind === 'flak' || kind === 'cannon' || kind === 'missile' || kind === 'shell';
  const n = tmpNormal.copy(normal || FORWARD_Z).lengthSq() > 1e-8 ? normal.clone() : new THREE.Vector3(0, 1, 0);
  n.normalize();
  target.updateWorldMatrix(true, true);
  const inv = new THREE.Matrix4().copy(target.matrixWorld).invert();
  const baseWorld = opts.size ?? (kind === 'flak' || kind === 'missile' ? 0.62 + Math.random() * 0.36 : kind === 'cannon' ? 0.34 + Math.random() * 0.16 : 0.22 + Math.random() * 0.12);
  const worldSize = baseWorld * (0.86 + Math.random() * 0.3);
  const variants = decalMats.filter((m) => m.shell === shell);
  const mat = variants[Math.floor(Math.random() * variants.length)].mat;
  const mesh = new THREE.Mesh(decalGeo, mat);
  mesh.userData[DECAL_FLAG] = true;
  mesh.name = 'bullet_hole';
  tmpQuat.setFromUnitVectors(FORWARD_Z, n);
  tmpQuat.multiply(new THREE.Quaternion().setFromAxisAngle(FORWARD_Z, Math.random() * Math.PI * 2));
  tmpScale.set(worldSize, worldSize, worldSize);
  tmpPoint.copy(point).addScaledVector(n, worldSize * 0.035 + 0.006);
  const world = new THREE.Matrix4().compose(tmpPoint, tmpQuat, tmpScale);
  world.premultiply(inv);
  world.decompose(mesh.position, mesh.quaternion, mesh.scale);
  mesh.matrix.copy(world);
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

// --- surface sampling -------------------------------------------------------
// Cumulative triangle areas per geometry let the scatter code drop holes on
// random spots of the real skin: no raycast can miss, so a hole never floats.
const triCache = new WeakMap();
function geometryTriAreas(geo) {
  let data = triCache.get(geo);
  if (data) return data;
  const pos = geo.attributes && geo.attributes.position;
  if (!pos) return null;
  const idx = geo.index ? geo.index.array : null;
  const triCount = Math.floor((idx ? idx.length : pos.count) / 3);
  if (!triCount) return null;
  const cum = new Float32Array(triCount);
  let total = 0;
  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx[t * 3] : t * 3;
    const i1 = idx ? idx[t * 3 + 1] : t * 3 + 1;
    const i2 = idx ? idx[t * 3 + 2] : t * 3 + 2;
    const ax = pos.getX(i0), ay = pos.getY(i0), az = pos.getZ(i0);
    const bx = pos.getX(i1) - ax, by = pos.getY(i1) - ay, bz = pos.getZ(i1) - az;
    const cx = pos.getX(i2) - ax, cy = pos.getY(i2) - ay, cz = pos.getZ(i2) - az;
    const nx = by * cz - bz * cy, ny = bz * cx - bx * cz, nz = bx * cy - by * cx;
    total += 0.5 * Math.sqrt(nx * nx + ny * ny + nz * nz);
    cum[t] = total;
  }
  // Scale the triangle areas into world size so mixed-scale rigs weight fairly.
  geo.getAttribute('position').needsUpdate = false;
  data = { cum, total, triCount, pos, idx };
  triCache.set(geo, data);
  return data;
}

function sampleMeshSurface(mesh) {
  const geo = mesh.geometry;
  const data = geometryTriAreas(geo);
  if (!data || !(data.total > 0)) return null;
  // Random triangle, area weighted.
  const r = Math.random() * data.total;
  let lo = 0, hi = data.triCount - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (data.cum[mid] < r) lo = mid + 1; else hi = mid;
  }
  const t = lo;
  const { pos, idx } = data;
  const i0 = idx ? idx[t * 3] : t * 3;
  const i1 = idx ? idx[t * 3 + 1] : t * 3 + 1;
  const i2 = idx ? idx[t * 3 + 2] : t * 3 + 2;
  triA.fromBufferAttribute(pos, i0);
  triB.fromBufferAttribute(pos, i1);
  triC.fromBufferAttribute(pos, i2);
  let u = Math.random(), v = Math.random();
  if (u + v > 1) { u = 1 - u; v = 1 - v; }
  const w = 1 - u - v;
  triPoint.copy(triA).multiplyScalar(w).addScaledVector(triB, u).addScaledVector(triC, v);
  triE1.subVectors(triB, triA);
  triE2.subVectors(triC, triA);
  triNormal.crossVectors(triE1, triE2);
  if (triNormal.lengthSq() < 1e-14) return null;
  triNormal.normalize();
  const worldPoint = triPoint.clone().applyMatrix4(mesh.matrixWorld);
  const worldNormal = triNormal.clone().transformDirection(mesh.matrixWorld).normalize();
  return { point: worldPoint, normal: worldNormal };
}

// Throw `count` holes at random spots on a rig (aircraft, ship, vehicle). Every
// hole is dropped on a real triangle of a visible skin mesh and attached to
// that mesh, so it sits on the hull and moves with the part.
export function scatterBulletHoles(target, count = 3, opts = {}) {
  if (!target || count <= 0) return 0;
  const root = opts.root || target;
  root.updateWorldMatrix(true, true);
  const kind = opts.kind || 'bullet';
  const shell = kind === 'flak' || kind === 'cannon' || kind === 'missile' || kind === 'shell';
  const meshes = [];
  root.traverse((o) => {
    if (!o.isMesh || !o.visible || isDecalMesh(o)) return;
    const m = o.material;
    if (m && (m.transparent && m.opacity < 0.75)) return;
    if (!o.geometry || !o.geometry.attributes || !o.geometry.attributes.position) return;
    meshes.push(o);
  });
  if (!meshes.length) return 0;
  // Rank change: big painted skins (wings, hull) get holes, not tiny lamps.
  let candidates = meshes.map((mesh) => {
    const data = geometryTriAreas(mesh.geometry);
    return { mesh, area: data ? data.total : 0 };
  }).filter((c) => c.area > 0);
  if (!candidates.length) return 0;
  const maxArea = Math.max(...candidates.map((c) => c.area));
  candidates = candidates.filter((c) => c.area >= maxArea * 0.02);
  // Scale hole size with the target so a 747 gets holes you can see too.
  const box = new THREE.Box3().setFromObject(root);
  const diag = box.isEmpty() ? 10 : box.getSize(tmpVec).length();
  const sizeBase = Math.max(0.7, Math.min(2.4, diag / 22));
  const baseSize = opts.size ?? (kind === 'missile' ? 0.55 : kind === 'flak' ? 0.42 : kind === 'cannon' ? 0.3 : 0.22) * sizeBase;
  const totalArea = candidates.reduce((s, c) => s + c.area, 0);
  let placed = 0;
  for (let i = 0; i < count; i++) {
    let pick = candidates[0];
    let r = Math.random() * totalArea;
    for (const c of candidates) {
      r -= c.area;
      if (r <= 0) { pick = c; break; }
    }
    const sample = sampleMeshSurface(pick.mesh);
    if (!sample) continue;
    addBulletHole(pick.mesh, sample.point, sample.normal, { ...opts, kind, size: baseSize * (0.85 + Math.random() * 0.35) });
    placed++;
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
