import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Both levels follow the same bent bag. The open mouth fits the retaining hoop. */
export function makePocketNet(radius: number, depth: number, bend: number, cord: THREE.Material, distant: THREE.Material): THREE.LOD {
  const rows = 8, strands = 12;
  const point = (angle: number, t: number) => {
    const width = radius * (0.98 + 0.12 * Math.sin(Math.PI * t) - 0.88 * t ** 3);
    return new THREE.Vector3(
      Math.sin(angle) * width + bend * THREE.MathUtils.smoothstep(t, 0.14, 0.93),
      -depth * t,
      Math.cos(angle) * width,
    );
  };
  const cords: THREE.BufferGeometry[] = [];
  for (let i = 0; i < strands; i++) {
    for (const hand of [-1, 1]) {
      const knots: THREE.Vector3[] = [];
      for (let j = 0; j <= rows; j++) {
        const angle = (2 * i + hand * j) * Math.PI / strands;
        knots.push(point(angle, j / rows));
      }
      const curve = new THREE.CatmullRomCurve3(knots);
      cords.push(new THREE.TubeGeometry(curve, rows * 3, 0.0017, 5, false));
    }
  }
  const weave = mergeGeometries(cords)!;
  for (const piece of cords) piece.dispose();
  const profile = Array.from({length: rows + 1}, (_, j) => {
    const p = point(0, j / rows);
    return new THREE.Vector2(p.z, p.y);
  }).reverse();
  const shell = new THREE.LatheGeometry(profile, 24);
  const pos = shell.attributes.position;
  for (let i = 0; i < pos.count; i++)
    pos.setX(i, pos.getX(i) + bend * THREE.MathUtils.smoothstep(-pos.getY(i) / depth, 0.14, 0.93));
  shell.computeVertexNormals();
  const lod = new THREE.LOD();
  lod.addLevel(new THREE.Mesh(weave, cord), 0);
  lod.addLevel(new THREE.Mesh(shell, distant), 1.8, 0.12);
  return lod;
}
