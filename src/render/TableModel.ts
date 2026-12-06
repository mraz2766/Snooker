import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { TableSpec } from '../physics/specs';
import type { TableGeom, Vec2 } from '../physics/table';
import { makeBedTexture, makeBlob, makeLeatherGrain, makeNet, makeWood } from './textures';
import { makeFelt } from './felt';
import { makePocketNet } from './PocketNet';

/**
 * Procedural, dimensionally exact table model built from the same geometry the physics uses:
 * cushion rubber follows the real nose profile and jaw angles, pockets are true drop holes with
 * rounded knuckles, rails are cut around the pockets, and markings sit at their regulation spots.
 */

interface RailArc {
  cx: number;
  cz: number;
  r: number;
  a0: number;
  a1: number;
  pocket: number;
}

export class TableModel {
  readonly group = new THREE.Group();
  readonly bed: THREE.Mesh;
  readonly railTopY: number;
  readonly outerX: number;
  readonly outerZ: number;
  readonly pocketMarkers: THREE.Mesh[] = [];
  private disposables: { dispose(): void }[] = [];

  constructor(spec: TableSpec, geom: TableGeom, maxAniso: number) {
    const { HL, HW } = geom;
    const cd = spec.cushionDepth;
    this.railTopY = spec.cushionTopH + 0.0015;
    const X0 = HL + cd;
    const Z0 = HW + cd;
    this.outerX = X0 + spec.railW;
    this.outerZ = Z0 + spec.railW;

    // ---------- materials ----------
    let extent = cd + spec.railW * 0.5;
    for (const p of geom.pockets) {
      extent = Math.max(extent, Math.abs(p.x) - HL + p.r + 0.012, Math.abs(p.z) - HW + p.r + 0.012);
    }
    const bedTex = makeBedTexture(spec, geom, extent, maxAniso);
    const sheenCol = new THREE.Color(spec.clothColor).lerp(new THREE.Color(0xe8f2e0), spec.mode === 'snooker' ? 0.06 : 0.18);
    const bedMat = makeFelt(
      new THREE.MeshPhysicalMaterial({
        map: bedTex.map,
        roughness: 0.92,
        sheen: 0.55,
        sheenRoughness: 0.5,
        sheenColor: sheenCol,
        envMapIntensity: 0.6,
      }),
    );
    const cushionMat = makeFelt(
      new THREE.MeshPhysicalMaterial({
        color: new THREE.Color(spec.clothColor),
        roughness: 0.9,
        sheen: 0.65,
        sheenRoughness: 0.4,
        sheenColor: sheenCol,
        envMapIntensity: 0.6,
        side: THREE.DoubleSide,
      }),
      { contrast: 0.66, nap: 0 },
    );
    const throatMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(spec.clothDark).multiplyScalar(0.55), roughness: 1 });
    // rail finish per discipline: polished mahogany (snooker), dark walnut satin (Chinese 8-ball),
    // honey maple lacquer (9-ball) — all with a thin clearcoat, like a finished scale model
    const woods: Record<string, [string, string, string, string]> = {
      snooker: ['#5a2412', '#3b160a', '#3a170b', '#250d05'],
      eightball: ['#2c1a12', '#1a0f09', '#21140d', '#140b06'],
      nineball: ['#8a5a2e', '#61391a', '#4a2b14', '#2f1a0b'],
    };
    const [w0, w1, w2, w3] = woods[spec.mode];
    const woodTex = makeWood(w0, w1, 4, maxAniso);
    woodTex.repeat.set(1, 1);
    const railMat = new THREE.MeshPhysicalMaterial({
      map: woodTex,
      roughness: spec.mode === 'eightball' ? 0.44 : 0.31,
      // thin satin coat: a mirror coat reflects the overhead softboxes and bleaches the wood
      clearcoat: 0.42,
      clearcoatRoughness: 0.22,
      envMapIntensity: 0.65,
    });
    const darkWoodTex = makeWood(w2, w3, 9, maxAniso);
    darkWoodTex.repeat.set(1.5, 2);
    const bodyMat = new THREE.MeshPhysicalMaterial({ map: darkWoodTex, roughness: 0.5, clearcoat: 0.25, clearcoatRoughness: 0.3, envMapIntensity: 0.4 });
    const grain = makeLeatherGrain();
    const leatherMat = new THREE.MeshPhysicalMaterial({
      color: spec.mode === 'snooker' ? 0x855936 : 0x4d3021, roughness: 0.86,
      roughnessMap: grain, bumpMap: grain, bumpScale: 0.0004,
      clearcoat: 0.14, clearcoatRoughness: 0.52, side: THREE.DoubleSide,
    });
    this.disposables.push(grain);
    // moulded black pocket liners of a Chinese 8-ball table
    const linerMat = new THREE.MeshPhysicalMaterial({ color: 0x111113, roughness: 0.5, clearcoat: 0.5, clearcoatRoughness: 0.3, side: THREE.DoubleSide });
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xc9a24a, metalness: 1, roughness: 0.28 });
    this.disposables.push(linerMat, bedTex.map, woodTex, darkWoodTex, bedMat, cushionMat, throatMat, railMat, bodyMat, leatherMat, brassMat);

    // ---------- bed (cloth over slate, with real drop holes) ----------
    const bedShape = new THREE.Shape();
    const bx = HL + extent;
    const bz = HW + extent;
    bedShape.moveTo(-bx, -bz);
    bedShape.lineTo(bx, -bz);
    bedShape.lineTo(bx, bz);
    bedShape.lineTo(-bx, bz);
    bedShape.closePath();
    for (const p of geom.pockets) {
      const hole = new THREE.Path();
      hole.absarc(p.x, -p.z, p.r, 0, Math.PI * 2, true);
      bedShape.holes.push(hole);
    }
    const bedGeo = new THREE.ExtrudeGeometry(bedShape, { depth: 0.045, bevelEnabled: false, curveSegments: 48 });
    bedGeo.rotateX(-Math.PI / 2);
    bedGeo.translate(0, -0.045, 0);
    // planar UVs in metres → bed texture space
    const pos = bedGeo.attributes.position as THREE.BufferAttribute;
    const uv = bedGeo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const u = (x - bedTex.minX) / bedTex.w;
      const v = 1 - (z - bedTex.minZ) / bedTex.h;
      uv.setXY(i, u, v);
    }
    uv.needsUpdate = true;
    // group 0 = caps (cloth), group 1 = sides (hole throats)
    this.bed = new THREE.Mesh(bedGeo, [bedMat, throatMat]);
    this.bed.receiveShadow = true;
    this.group.add(this.bed);


    // ---------- cushions ----------
    const profile: [number, number][] = [
      [0.011, 0.0],
      [0.0, spec.noseH],
      [0.0035, spec.cushionTopH - 0.0025],
      [0.0095, spec.cushionTopH],
      [cd + 0.004, spec.cushionTopH],
    ];
    // full-depth cushions to the jaw end: the facing is a solid cloth-covered block that meets the
    // pocket liner, as on a real table (trimming them to the rail cut left thin cloth "blades")
    for (const c of geom.cushions) {
      const geo = sweepCushion(c.points, c.sharp, c.anchor, c.nx, c.nz, profile, []);
      const mesh = new THREE.Mesh(geo, cushionMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }

    // ---------- rails ----------
    const { polygon, arcs } = railInnerBoundary(geom, X0, Z0, spec);
    const corner = 0.06;
    const OX = this.outerX;
    const OZ = this.outerZ;
    const railShape = new THREE.Shape();
    railShape.moveTo(-OX + corner, -OZ);
    railShape.lineTo(OX - corner, -OZ);
    railShape.quadraticCurveTo(OX, -OZ, OX, -OZ + corner);
    railShape.lineTo(OX, OZ - corner);
    railShape.quadraticCurveTo(OX, OZ, OX - corner, OZ);
    railShape.lineTo(-OX + corner, OZ);
    railShape.quadraticCurveTo(-OX, OZ, -OX, OZ - corner);
    railShape.lineTo(-OX, -OZ + corner);
    railShape.quadraticCurveTo(-OX, -OZ, -OX + corner, -OZ);
    const hole = new THREE.Path(polygon.map((p) => new THREE.Vector2(p.x, -p.z)));
    railShape.holes.push(hole);
    const railH = 0.075;
    const bevel = 0.007;
    const railGeo = new THREE.ExtrudeGeometry(railShape, {
      depth: railH - bevel * 2,
      bevelEnabled: true,
      bevelThickness: bevel,
      bevelSize: bevel * 0.8,
      bevelOffset: -bevel * 0.8,
      bevelSegments: 5,
      curveSegments: 24,
    });
    railGeo.rotateX(-Math.PI / 2);
    railGeo.translate(0, this.railTopY - railH + bevel, 0);
    mapBoardGrain(railGeo, OX, OZ);
    const rail = new THREE.Mesh(railGeo, railMat);
    rail.castShadow = true;
    rail.receiveShadow = true;
    this.group.add(rail);

    // pocket fittings: leather-wrapped lips along the rail cut + bags
    const net = makeNet();
    net.repeat.set(1.5, 1);
    this.disposables.push(net);
    const netMat = new THREE.MeshStandardMaterial({
      map: net,
      alphaTest: 0.45,
      transparent: false,
      side: THREE.DoubleSide,
      roughness: 0.9,
      color: 0xffffff,
    });
    const cord = new THREE.MeshStandardMaterial({ color: 0xe2cda7, roughness: 0.98 });
    this.disposables.push(cord);
    this.disposables.push(netMat);
    // pocket liners: one moulded piece per cut — inner wall down into the drop, rolled lip, and a
    // thin flange lying on the rail top (leather on snooker, moulded black rubber on Chinese 8-ball,
    // leather with a brass edge on 9-ball)
    const linerFace = (spec.mode === 'eightball' ? linerMat : leatherMat).clone();
    linerFace.vertexColors = true;
    this.disposables.push(linerFace);
    const T = this.railTopY;
    const flange = spec.mode === 'snooker' ? 0.076 : spec.mode === 'nineball' ? 0.047 : 0.034;
    const thread = new THREE.MeshStandardMaterial({ color: 0xb89771, roughness: 0.94 });
    this.disposables.push(thread);
    for (const a of arcs) {
      const span = a.a1 - a.a0;
      const R = a.r;
      const prof: [number, number][] = [
        [R - 0.0035, -0.05],
        [R - 0.0035, T - 0.012],
        [R - 0.0029, T - 0.0055],
        [R - 0.0012, T - 0.0012],
        [R + 0.0022, T + 0.005],
        [R + 0.008, T + 0.007],
        [R + flange * 0.72, T + 0.005],
        [R + flange * 0.94, T + 0.0035],
        [R + flange, T + 0.0008],
        [R + flange, T - 0.003],
        [R + flange - 0.0006, T - 0.016],
      ];
      // lathe angle φ: x = sin φ, z = cos φ → world angle θ = π/2 − φ
      const liner = new THREE.LatheGeometry(
        prof.map(([r, y]) => new THREE.Vector2(r, y)),
        Math.max(12, Math.round(span * 40)),
        Math.PI / 2 - a.a1,
        span,
      );
      // Flare the saddle towards the rail edge, wrapping over its outer face.
      const outerRadius = (angle: number) => {
        const dx = Math.cos(angle), dz = Math.sin(angle);
        const toX = (OX - Math.sign(dx) * a.cx) / Math.max(0.001, Math.abs(dx));
        const toZ = (OZ - Math.sign(dz) * a.cz) / Math.max(0.001, Math.abs(dz));
        const axis = geom.pockets[a.pocket];
        const flare = THREE.MathUtils.smoothstep(dx * axis.ax + dz * axis.az, 0, 0.8);
        let edge = Math.min(toX, toZ);
        const x = a.cx + edge * dx, z = a.cz + edge * dz;
        // The board has a rounded outside corner. Wrap the leather around
        // that curve, including its drop over the fascia.
        if (Math.abs(x) > OX - corner && Math.abs(z) > OZ - corner) {
          const ox = a.cx - Math.sign(x) * (OX - corner), oz = a.cz - Math.sign(z) * (OZ - corner);
          const along = ox * dx + oz * dz;
          edge = -along + Math.sqrt(Math.max(0, along * along - ox * ox - oz * oz + corner * corner));
        }
        return Math.min(edge + 0.0015, R + flange * (1 + 1.12 * flare));
      };
      const coords = liner.attributes.position;
      const shades = new Float32Array(coords.count * 3);
      for (let i = 0; i < coords.count; i++) {
        const x = coords.getX(i), z = coords.getZ(i);
        const angle = Math.atan2(z, x);
        const u = THREE.MathUtils.clamp((Math.hypot(x,z) - R) / flange, 0, 1);
        const r = Math.hypot(x,z) + u * (outerRadius(angle) - R - flange);
        const y = coords.getY(i);
        const shade = 0.24 + 0.76 * THREE.MathUtils.smoothstep(y, -0.032, T + 0.006);
        shades.set([shade, shade, shade], 3 * i);
        coords.setXYZ(i, Math.cos(angle) * r, y, Math.sin(angle) * r);
      }
      liner.setAttribute('color', new THREE.BufferAttribute(shades, 3));
      liner.computeVertexNormals();
      liner.translate(a.cx, 0, a.cz);
      const mesh = new THREE.Mesh(liner, linerFace);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      // An inset seam follows the bend of the saddle. On American tables the
      // same edge is a continuous brass bead; Chinese rubber is left unstitched.
      if (spec.mode !== 'eightball') {
        const count = Math.ceil(span * (R + flange) / 0.008);
        const bead = new THREE.SphereGeometry(1, 6, 4);
        const stitching = new THREE.InstancedMesh(bead, spec.mode === 'nineball' ? brassMat : thread, count);
        const stitch = new THREE.Object3D();
        for (let i = 0; i < count; i++) {
          const angle = a.a0 + span * (i + 0.5) / count;
          const r = R + (outerRadius(angle) - R) * 0.72;
          stitch.position.set(a.cx + r * Math.cos(angle), T + 0.0051, a.cz + r * Math.sin(angle));
          stitch.rotation.y = -angle;
          stitch.scale.set(0.0008, 0.0008, r * span / count * (spec.mode === 'nineball' ? 0.56 : 0.35));
          stitch.updateMatrix();
          stitching.setMatrixAt(i, stitch.matrix);
        }
        this.group.add(stitching);
        this.disposables.push(stitching);
      }
    }
    const nets = new Map<number, THREE.LOD>();
    for (const p of geom.pockets) {
      const r = p.r;
      if (spec.mode === 'nineball') {
        const funnel = new THREE.LatheGeometry([
          new THREE.Vector2(0.006, -0.24), new THREE.Vector2(r * 0.75, -0.18),
          new THREE.Vector2(r * 1.08, -0.10), new THREE.Vector2(r * 0.98, -0.045),
        ], 32);
        const bag = new THREE.Mesh(funnel, leatherMat);
        bag.position.set(p.x, 0, p.z);
        this.group.add(bag);
      } else {
        const depth = spec.mode === 'snooker' ? 0.34 : 0.26;
        const existing = nets.get(r);
        const bag = existing?.clone() ?? makePocketNet(r, depth, spec.mode === 'snooker' ? 0.125 : 0.085, cord, netMat);
        if (!existing) nets.set(r, bag);
        bag.rotation.y = -Math.atan2(p.az, p.ax);
        bag.position.set(p.x, -0.046, p.z);
        this.group.add(bag);
      }
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r * 1.0, 0.003, 8, 40), spec.mode === 'eightball' ? linerMat : brassMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(p.x, -0.047, p.z);
      this.group.add(ring);
      // pocket highlight ring (used by the aim guide to show the predicted pocket)
      const marker = new THREE.Mesh(
        new THREE.RingGeometry(r * 0.88, r * 1.0, 48),
        new THREE.MeshBasicMaterial({ color: 0x5cff9a, transparent: true, opacity: 0, depthWrite: false }),
      );
      marker.rotation.x = -Math.PI / 2;
      marker.position.set(p.x, 0.0015, p.z);
      marker.renderOrder = 5;
      this.disposables.push(marker.material);
      this.pocketMarkers.push(marker);
      this.group.add(marker);
    }

    // rail sights / markings
    if (spec.mode !== 'snooker') {
      const pearl = new THREE.MeshPhysicalMaterial({ color: 0xf2efe6, roughness: 0.2, clearcoat: 1, iridescence: 0.6 });
      this.disposables.push(pearl);
      const diamond = new THREE.Shape();
      const s = 0.009;
      diamond.moveTo(0, -s);
      diamond.lineTo(s * 0.55, 0);
      diamond.lineTo(0, s);
      diamond.lineTo(-s * 0.55, 0);
      diamond.closePath();
      const dGeo = new THREE.ShapeGeometry(diamond);
      dGeo.rotateX(-Math.PI / 2);
      const mid = cd + spec.railW / 2;
      const put = (x: number, z: number, rot: number) => {
        const m = new THREE.Mesh(dGeo, pearl);
        m.position.set(x, this.railTopY + 0.0005, z);
        m.rotation.y = rot;
        this.group.add(m);
      };
      for (let i = 1; i < 8; i++) {
        if (i === 4) continue;
        const x = -HL + (i * spec.playL) / 8;
        put(x, HW + mid, Math.PI / 2);
        put(x, -HW - mid, Math.PI / 2);
      }
      for (let i = 1; i < 4; i++) {
        const z = -HW + (i * spec.playW) / 4;
        put(HL + mid, z, 0);
        put(-HL - mid, z, 0);
      }
    }

    // ---------- body, frieze and legs ----------
    const bodyH = spec.mode === 'snooker' ? 0.2 : 0.17;
    const bodyTop = this.railTopY - railH;
    // The six aprons terminate at their pocket irons. The bags hang in these
    // openings, with a narrow chassis carrying the slate and the tops of the legs.
    const chassis = new THREE.Mesh(new RoundedBoxGeometry(2 * (HL - 0.065), bodyH * 0.64, 2 * (HW - 0.065), 2, 0.009), bodyMat);
    chassis.position.y = bodyTop - bodyH * 0.68;
    chassis.castShadow = true;
    this.group.add(chassis);
    const panelMat = new THREE.MeshPhysicalMaterial({
      map: darkWoodTex, color: 0xbca799, roughness: 0.43, clearcoat: 0.26, clearcoatRoughness: 0.28,
    });
    this.disposables.push(panelMat);
    const apron = (length: number, poses: THREE.Object3D[]) => {
      // Repeated rails, beads and recessed panels share one draw per profile and length.
      for (const [width, height, depth, dy, face, radius, material] of [
        [length, bodyH, 0.12, -bodyH / 2, 0, 0.008, bodyMat],
        [length + 0.006, 0.017, 0.13, -0.014, 0.002, 0.006, railMat],
        [length + 0.004, 0.028, 0.138, -bodyH + 0.008, 0.004, 0.009, railMat],
        [length - 0.07, bodyH * 0.48, 0.012, -bodyH * 0.5, 0.06, 0.005, panelMat],
      ] as const) {
        const geo = new RoundedBoxGeometry(width, height, depth, 2, radius);
        const pos = geo.attributes.position, uv = geo.attributes.uv;
        for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / 1.25, (pos.getY(i) + pos.getZ(i)) / 0.29);
        geo.translate(0, bodyTop + dy, face);
        const pieces = new THREE.InstancedMesh(geo, material, poses.length);
        poses.forEach((pose, i) => pieces.setMatrixAt(i, pose.matrix));
        pieces.castShadow = pieces.receiveShadow = true;
        this.disposables.push(pieces);
        this.group.add(pieces);
      }
    };
    const pose = (x: number, z: number, yaw: number) => {
      const o = new THREE.Object3D();
      o.position.set(x, 0, z);
      o.rotation.y = yaw;
      o.updateMatrix();
      return o;
    };
    const sides: THREE.Object3D[] = [];
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      sides.push(pose(sx * HL * 0.5, sz * (OZ - 0.092), sz > 0 ? 0 : Math.PI));
    apron(HL - 0.145, sides);
    apron(2 * HW - 0.15, [pose(OX - 0.092, 0, Math.PI / 2), pose(-OX + 0.092, 0, -Math.PI / 2)]);
    const floorY = -spec.tableHeight;
    const legTop = bodyTop - bodyH;
    const legH = legTop - floorY;
    // legs carry the grain lengthwise
    const legTex = darkWoodTex.clone();
    legTex.needsUpdate = true;
    legTex.center.set(0.5, 0.5);
    legTex.rotation = Math.PI / 2;
    legTex.repeat.set(0.6, 0.35);
    const legMat = bodyMat.clone();
    legMat.map = legTex;
    this.disposables.push(legTex, legMat);
    const legXs = spec.mode === 'snooker' ? [-1, -0.33, 0.33, 1] : [-1, 1];
    const footMat = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.6 });
    this.disposables.push(footMat);
    let legGeo: THREE.BufferGeometry;
    if (spec.mode === 'eightball') {
      // Chinese tournament table: heavy square legs with a slight taper and a levelling foot
      const w = 0.13;
      legGeo = new RoundedBoxGeometry(w, legH - 0.03, w, 3, 0.012);
      const pos = legGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const t = (pos.getY(i) + (legH - 0.03) / 2) / (legH - 0.03); // 0 bottom → 1 top
        const k = 0.82 + 0.18 * t;
        pos.setX(i, pos.getX(i) * k);
        pos.setZ(i, pos.getZ(i) * k);
      }
      legGeo.computeVertexNormals();
      legGeo.translate(0, floorY + 0.03 + (legH - 0.03) / 2, 0);
    } else {
      const legProfile: THREE.Vector2[] = [];
      const L = (r: number, t: number) => legProfile.push(new THREE.Vector2(r, floorY + t * legH));
      const thick = spec.mode === 'snooker' ? 1.25 : 1;
      L(0.001, 0.03);
      L(0.05 * thick, 0.03);
      L(0.055 * thick, 0.05);
      L(0.058 * thick, 0.065);
      L(0.058 * thick, 0.077);
      L(0.046 * thick, 0.086);
      L(0.041 * thick, 0.12);
      L(0.058 * thick, 0.2);
      L(0.067 * thick, 0.28);
      L(0.064 * thick, 0.34);
      L(0.05 * thick, 0.46);
      L(0.044 * thick, 0.6);
      L(0.047 * thick, 0.7);
      L(0.058 * thick, 0.76);
      L(0.047 * thick, 0.82);
      L(0.060 * thick, 0.84);
      L(0.060 * thick, 0.86);
      L(0.047 * thick, 0.875);
      L(0.064 * thick, 0.89);
      L(0.064 * thick, 0.91);
      L(0.066 * thick, 0.95);
      L(0.066 * thick, 1);
      L(0.001, 1);
      legGeo = new THREE.LatheGeometry(legProfile, 40);
    }
    const footGeo = new THREE.CylinderGeometry(0.032, 0.036, 0.03, 24);
    footGeo.translate(0, floorY + 0.015, 0);
    const footShadow = makeBlob();
    const shadowMat = new THREE.MeshBasicMaterial({ map: footShadow, transparent: true, opacity: 0.78, depthWrite: false });
    const shadows = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.32, 0.30).rotateX(-Math.PI / 2), shadowMat, legXs.length * 2);
    this.disposables.push(footShadow, shadowMat, shadows);
    let footIndex = 0;
    for (const fx of legXs)
      for (const sz of [-1, 1]) {
        const leg = new THREE.Mesh(legGeo, legMat);
        leg.position.set(fx * (OX - 0.29), 0, sz * (OZ - 0.155));
        leg.castShadow = true;
        leg.receiveShadow = true;
        this.group.add(leg);
        const foot = new THREE.Mesh(footGeo, footMat);
        foot.position.copy(leg.position);
        this.group.add(foot);
        shadows.setMatrixAt(footIndex++, new THREE.Matrix4().makeTranslation(foot.position.x, floorY + 0.003, foot.position.z));
      }
    shadows.renderOrder = 2;
    this.group.add(shadows);

    // a used chalk cube resting on the rail, cup side up: the kind of thing that makes a table
    // read as a real object rather than a render
    {
      const c = document.createElement('canvas');
      c.width = c.height = 128;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#2f6fb0';
      ctx.fillRect(0, 0, 128, 128);
      for (let i = 0; i < 900; i++) {
        ctx.fillStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,40,0.08)';
        ctx.fillRect(Math.random() * 128, Math.random() * 128, 1 + Math.random() * 2, 1 + Math.random() * 2);
      }
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      const chalkMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 1 });
      const cupC = document.createElement('canvas');
      cupC.width = cupC.height = 128;
      const cctx = cupC.getContext('2d')!;
      const g = cctx.createRadialGradient(60, 66, 4, 64, 64, 56);
      g.addColorStop(0, 'rgba(18,50,95,0.95)');
      g.addColorStop(0.7, 'rgba(30,80,140,0.8)');
      g.addColorStop(1, 'rgba(47,111,176,0)');
      cctx.fillStyle = g;
      cctx.fillRect(0, 0, 128, 128);
      const cupTex = new THREE.CanvasTexture(cupC);
      cupTex.colorSpace = THREE.SRGBColorSpace;
      const cupMat = new THREE.MeshStandardMaterial({ map: cupTex, transparent: true, roughness: 1, depthWrite: false });
      this.disposables.push(tex, chalkMat, cupTex, cupMat);
      const size = 0.022;
      const cube = new THREE.Mesh(new RoundedBoxGeometry(size, size * 0.95, size, 3, 0.0025), chalkMat);
      const cup = new THREE.Mesh(new THREE.PlaneGeometry(size * 0.85, size * 0.85), cupMat);
      cup.rotation.x = -Math.PI / 2;
      cup.position.y = size * 0.475 + 0.0002;
      const chalk = new THREE.Group();
      chalk.add(cube, cup);
      chalk.position.set(-HL + spec.playL * 0.18, this.railTopY + size * 0.475, -(HW + cd + spec.railW * 0.55));
      chalk.rotation.y = 0.35;
      cube.castShadow = true;
      cube.receiveShadow = true;
      this.group.add(chalk);
    }
  }

  dispose(): void {
    this.group.traverse((o) => {
      if ((o as THREE.Mesh).geometry) (o as THREE.Mesh).geometry.dispose();
    });
    for (const d of this.disposables) if (!(d as { userData?: { shared?: boolean } }).userData?.shared) d.dispose();
  }
}

/** Cut the grain lengthwise on each board, including end rails and vertical faces. */
function mapBoardGrain(geo: THREE.ExtrudeGeometry, halfX: number, halfZ: number): void {
  const pos = geo.attributes.position, uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i += 3) {
    const cx = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3;
    const cz = (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3;
    const long = halfZ - Math.abs(cz) < halfX - Math.abs(cx);
    for (let j = i; j < i + 3; j++) {
      const along = long ? pos.getX(j) : pos.getZ(j);
      const inset = long ? Math.abs(pos.getZ(j)) - halfZ : Math.abs(pos.getX(j)) - halfX;
      uv.setXY(j, along / 1.25, (inset + pos.getY(j)) / 0.29);
    }
  }
}

/** Sweep the cushion cross-section along the nose outline (with mitred joins). */
function sweepCushion(
  points: Vec2[],
  sharp: Vec2[],
  anchor: number[],
  nx: number,
  nz: number,
  profile: [number, number][],
  cuts: { x: number; z: number; r: number }[],
): THREE.BufferGeometry {
  // Offsets beyond the knuckle region follow the sharp outline (offsetting a small convex arc by
  // more than its radius would fold the surface).
  const sharpN = mitreNormals(sharp, nx, nz);
  const SMOOTH = 0.0045;
  // rubber behind the nose never extends into the rail's pocket cut: trim it to the cut circle
  const place = (p0: Vec2, v0: { x: number; z: number; k: number }, o: number, idx: number): [number, number] => {
    const p = o > SMOOTH ? sharp[anchor[idx]] : p0;
    const v = o > SMOOTH ? sharpN[anchor[idx]] : v0;
    let x = p.x + v.x * o * v.k;
    let z = p.z + v.z * o * v.k;
    if (o > 0.006) {
      for (const c of cuts) {
        const dx = x - c.x;
        const dz = z - c.z;
        const d = Math.hypot(dx, dz);
        if (d < c.r) {
          // pull back along the offset direction until on the circle (or back at the nose region)
          let lo = 0.004;
          let hi = o;
          for (let it = 0; it < 18; it++) {
            const m = (lo + hi) / 2;
            const mx = p.x + v.x * m * v.k;
            const mz = p.z + v.z * m * v.k;
            if (Math.hypot(mx - c.x, mz - c.z) < c.r) hi = m;
            else lo = m;
          }
          x = p.x + v.x * lo * v.k;
          z = p.z + v.z * lo * v.k;
        }
      }
    }
    return [x, z];
  };
  const n = points.length;
  const vN = mitreNormals(points, nx, nz);
  const sign = orientation(points, nx, nz);
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let base = 0;
  // path length for u
  const acc: number[] = [0];
  for (let i = 1; i < n; i++) acc.push(acc[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z));
  for (let s = 0; s < profile.length - 1; s++) {
    const [o0, y0] = profile[s];
    const [o1, y1] = profile[s + 1];
    for (let i = 0; i < n; i++) {
      const p = points[i];
      const v = vN[i];
      const [x0, z0] = place(p, v, o0, i);
      const [x1, z1] = place(p, v, o1, i);
      positions.push(x0, y0, z0);
      positions.push(x1, y1, z1);
      uvs.push(acc[i] * 8, s / profile.length, acc[i] * 8, (s + 1) / profile.length);
    }
    for (let i = 0; i < n - 1; i++) {
      const a = base + i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      // outward-facing winding (the old order was inside-out, so the rubber was back-face culled)
      if (sign > 0) indices.push(a, b, c, b, d, c);
      else indices.push(a, c, b, b, c, d);
    }
    base += n * 2;
  }
  // end caps
  for (const i of [0, n - 1]) {
    const p = points[i];
    const v = vN[i];
    const start = positions.length / 3;
    for (const [o, y] of profile) {
      const [x, z] = place(p, v, o, i);
      positions.push(x, y, z);
      uvs.push(0, 0);
    }
    const [ex, ez] = place(p, v, profile[profile.length - 1][0], i);
    positions.push(ex, 0, ez);
    uvs.push(0, 0);
    const cnt = profile.length + 1;
    for (let k = 1; k < cnt - 1; k++) indices.push(start, start + k, start + k + 1, start, start + k + 1, start + k);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function segNormals(points: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const dx = points[i + 1].x - points[i].x;
    const dz = points[i + 1].z - points[i].z;
    const l = Math.hypot(dx, dz) || 1;
    out.push({ x: -dz / l, z: dx / l });
  }
  return out;
}

/** +1 if left-hand segment normals point away from the table for this outline. */
function orientation(points: Vec2[], nx: number, nz: number): number {
  const segN = segNormals(points);
  let longest = 0;
  let li = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const l = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].z - points[i].z);
    if (l > longest) {
      longest = l;
      li = i;
    }
  }
  return segN[li].x * nx + segN[li].z * nz > 0 ? 1 : -1;
}

/** Outward mitre normal and mitre length factor at each vertex. */
function mitreNormals(points: Vec2[], nx: number, nz: number): { x: number; z: number; k: number }[] {
  const n = points.length;
  const segN = segNormals(points);
  const sign = orientation(points, nx, nz);
  const out: { x: number; z: number; k: number }[] = [];
  for (let i = 0; i < n; i++) {
    const a = segN[Math.max(0, i - 1)];
    const b = segN[Math.min(n - 2, i)];
    let mx = (a.x + b.x) * sign;
    let mz = (a.z + b.z) * sign;
    const ml = Math.hypot(mx, mz) || 1;
    mx /= ml;
    mz /= ml;
    const cos = (mx * a.x + mz * a.z) * sign;
    out.push({ x: mx, z: mz, k: 1 / Math.max(0.35, cos) });
  }
  return out;
}

/** Inner boundary of the wooden rail: rectangle behind the cushions, cut around each pocket. */
function railInnerBoundary(geom: TableGeom, X0: number, Z0: number, spec: TableSpec): { polygon: Vec2[]; arcs: RailArc[] } {
  const P = geom.pockets;
  const cut = (id: number) => ({ cx: P[id].x, cz: P[id].z, r: P[id].r + (spec.mode === 'snooker' ? 0.01 : 0.014) });
  const corners = [
    { x: -X0, z: -Z0, id: 0 },
    { x: X0, z: -Z0, id: 4 },
    { x: X0, z: Z0, id: 5 },
    { x: -X0, z: Z0, id: 1 },
  ];
  const mids: Record<number, number> = { 0: 2, 2: 3 };
  const poly: Vec2[] = [];
  const arcs: RailArc[] = [];

  const intersect = (ax: number, az: number, dx: number, dz: number, c: { cx: number; cz: number; r: number }) => {
    const fx = ax - c.cx;
    const fz = az - c.cz;
    const b = fx * dx + fz * dz;
    const cc = fx * fx + fz * fz - c.r * c.r;
    const disc = b * b - cc;
    if (disc < 0) return null;
    const s = Math.sqrt(disc);
    return [-b - s, -b + s];
  };
  const arc = (c: { cx: number; cz: number; r: number }, from: Vec2, to: Vec2, hint: Vec2, pocket: number) => {
    let a0 = Math.atan2(from.z - c.cz, from.x - c.cx);
    let a1 = Math.atan2(to.z - c.cz, to.x - c.cx);
    // choose direction whose midpoint is along the outward hint
    let da = a1 - a0;
    while (da <= -Math.PI) da += 2 * Math.PI;
    while (da > Math.PI) da -= 2 * Math.PI;
    const mid1 = a0 + da / 2;
    const alt = da > 0 ? da - 2 * Math.PI : da + 2 * Math.PI;
    const mid2 = a0 + alt / 2;
    const score = (a: number) => Math.cos(a) * hint.x + Math.sin(a) * hint.z;
    if (score(mid2) > score(mid1)) da = alt;
    const steps = 28;
    for (let i = 1; i < steps; i++) {
      const a = a0 + (da * i) / steps;
      poly.push({ x: c.cx + Math.cos(a) * c.r, z: c.cz + Math.sin(a) * c.r });
    }
    a1 = a0 + da;
    arcs.push({ cx: c.cx, cz: c.cz, r: c.r, a0: Math.min(a0, a1), a1: Math.max(a0, a1), pocket });
  };

  for (let e = 0; e < 4; e++) {
    const A = corners[e];
    const B = corners[(e + 1) % 4];
    const L = Math.hypot(B.x - A.x, B.z - A.z);
    const dx = (B.x - A.x) / L;
    const dz = (B.z - A.z) / L;
    const ca = cut(A.id);
    const cb = cut(B.id);
    const ta = intersect(A.x, A.z, dx, dz, ca)!;
    const tb = intersect(A.x, A.z, dx, dz, cb)!;
    const start = { x: A.x + dx * ta[1], z: A.z + dz * ta[1] };
    poly.push(start);
    const mid = mids[e];
    if (mid !== undefined) {
      const cm = cut(mid);
      const tm = intersect(A.x, A.z, dx, dz, cm)!;
      const p0 = { x: A.x + dx * tm[0], z: A.z + dz * tm[0] };
      const p1 = { x: A.x + dx * tm[1], z: A.z + dz * tm[1] };
      poly.push(p0);
      arc(cm, p0, p1, { x: P[mid].ax, z: P[mid].az }, mid);
      poly.push(p1);
    }
    const end = { x: A.x + dx * tb[0], z: A.z + dz * tb[0] };
    poly.push(end);
    // corner arc to the next edge's start
    const C = corners[(e + 2) % 4];
    const L2 = Math.hypot(C.x - B.x, C.z - B.z);
    const dx2 = (C.x - B.x) / L2;
    const dz2 = (C.z - B.z) / L2;
    const t2 = intersect(B.x, B.z, dx2, dz2, cb)!;
    const next = { x: B.x + dx2 * t2[1], z: B.z + dz2 * t2[1] };
    arc(cb, end, next, { x: P[B.id].ax, z: P[B.id].az }, B.id);
  }
  return { polygon: poly, arcs };
}
