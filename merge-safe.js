// --- safe geometry merge -----------------------------------------------------
// Parts come from boxes and planes (indexed) and from imported models (which
// may be unindexed, interleaved, or stored as Float64 / Int16 / normalized
// attributes). The vendor merge refuses a mixed list, so every part is first
// cut to the one shape every mesh can share: position, normal and uv, always
// unindexed and always in plain Float32 arrays.
// Extra attributes are dropped; the materials on this path do not use them.
import * as THREE from 'three';
import { mergeGeometries as mergeRaw } from 'three/addons/utils/BufferGeometryUtils.js';

// Copy one attribute into a plain Float32 buffer. getX/getY/getZ read through
// interleaved buffers, normalized integers and every typed array, so the copy
// has one array type no matter what the source model used.
function floatAttribute(attribute, itemSize) {
  const count = attribute.count;
  const out = new Float32Array(count * itemSize);
  for (let i = 0; i < count; i++) {
    const o = i * itemSize;
    out[o] = attribute.getX(i);
    if (itemSize > 1) out[o + 1] = attribute.getY(i);
    if (itemSize > 2) out[o + 2] = attribute.getZ(i);
    if (itemSize > 3) out[o + 3] = attribute.getW(i);
  }
  return new THREE.BufferAttribute(out, itemSize);
}

function prepare(geometry, keepColor) {
  const source = geometry.index ? geometry.toNonIndexed() : geometry;
  if (!source || !source.attributes.position) {
    if (source && source !== geometry) source.dispose();
    return null;
  }
  const count = source.attributes.position.count;
  if (!count) {
    if (source !== geometry) source.dispose();
    return null;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', floatAttribute(source.attributes.position, 3));
  if (source.attributes.normal) out.setAttribute('normal', floatAttribute(source.attributes.normal, 3));
  if (source.attributes.uv) out.setAttribute('uv', floatAttribute(source.attributes.uv, 2));
  else out.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2));
  if (keepColor) {
    if (source.attributes.color) out.setAttribute('color', floatAttribute(source.attributes.color, 3));
    else out.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(count * 3).fill(1), 3));
  }
  if (source !== geometry) source.dispose();
  if (!out.attributes.normal) out.computeVertexNormals();
  out.morphAttributes = {};
  out.morphTargetsRelative = false;
  return out;
}

export function mergeGeometries(geometries, useGroups = false) {
  if (!Array.isArray(geometries) || geometries.length === 0) return null;
  const valid = geometries.filter((geometry) =>
    geometry && geometry.attributes && geometry.attributes.position && geometry.attributes.position.count > 0);
  if (!valid.length) return null;
  // Keep vertex colours only when every part has them, so the merged geometry
  // is either fully coloured or not coloured at all.
  const keepColor = valid.every((geometry) => geometry.attributes.color);
  const prepared = [];
  for (const geometry of valid) {
    const copy = prepare(geometry, keepColor);
    if (copy) prepared.push(copy);
  }
  if (!prepared.length) return null;
  let merged = null;
  try {
    merged = mergeRaw(prepared, useGroups);
  } catch (error) {
    console.warn('Geometry merge skipped:', error && error.message ? error.message : error);
    merged = null;
  }
  for (const copy of prepared) copy.dispose();
  return merged;
}
