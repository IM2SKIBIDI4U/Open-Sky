// --- safe geometry merge -----------------------------------------------------
// Parts come from boxes and planes (indexed) and from extrudes and lathes (not
// indexed). The vendor merge refuses a mixed list, so each part is first cut to
// the one shape every mesh can share: position, normal and uv, always unindexed.
// Extra attributes are dropped; the materials on this path do not use them.
import * as THREE from 'three';
import { mergeGeometries as mergeRaw } from 'three/addons/utils/BufferGeometryUtils.js';

function prepare(geometry, keepColor) {
  const copy = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  if (!copy || !copy.attributes.position) return null;
  for (const name of Object.keys(copy.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') {
      if (name === 'color' && keepColor) continue;
      copy.deleteAttribute(name);
    }
  }
  if (keepColor && !copy.attributes.color) {
    const count = copy.attributes.position.count;
    copy.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(count * 3).fill(1), 3));
  }
  if (!copy.attributes.normal) copy.computeVertexNormals();
  if (!copy.attributes.uv) {
    const count = copy.attributes.position.count;
    copy.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2));
  }
  copy.morphAttributes = {};
  copy.morphTargetsRelative = false;
  return copy;
}

export function mergeGeometries(geometries, useGroups = false) {
  if (!Array.isArray(geometries) || geometries.length === 0) return null;
  const valid = geometries.filter((geometry) => geometry && geometry.attributes && geometry.attributes.position);
  const keepColor = valid.length > 0 && valid.every((geometry) => geometry.attributes.color);
  const prepared = [];
  for (const geometry of valid) {
    const copy = prepare(geometry, keepColor);
    if (copy) prepared.push(copy);
  }
  if (!prepared.length) return null;
  const merged = mergeRaw(prepared, useGroups);
  for (const copy of prepared) copy.dispose();
  return merged;
}
