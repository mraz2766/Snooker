import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { TableSpec } from '../physics/specs';
import type { TableGeom, Vec2 } from '../physics/table';
import { makeBedTexture, makeNet, makeWood } from './textures';
import { makeFelt } from './felt';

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
    const sheenCol = new THREE.Color(spec.clothColor).lerp(new THREE.Color(0xe8f2e0), 0.18);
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
        sheen: 1,
        sheenRoughness: 0.4,
        sheenColor: sheenCol,
        envMapIntensity: 0.6,
        side: THREE.DoubleSide,
      }),
      { contrast: 1.1, nap: 0 },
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
    woodTex.repeat.set(0.9, 4);
    const railMat = new THREE.MeshPhysicalMaterial({
      map: woodTex,
      roughness: spec.mode === 'eightball' ? 0.5 : 0.42,
      // thin satin coat: a mirror coat reflects the overhead softboxes and bleaches the wood
      clearcoat: 0.2,
      clearcoatRoughness: 0.35,
      envMapIntensity: 0.35,
    });
    const darkWoodTex = makeWood(w2, w3, 9, maxAniso);
    darkWoodTex.repeat.set(1.5, 2);
    const bodyMat = new THREE.MeshPhysicalMaterial({ map: darkWoodTex, roughness: 0.5, clearcoat: 0.25, clearcoatRoughness: 0.3, envMapIntensity: 0.4 });
    const leatherMat = new THREE.MeshPhysicalMaterial({ color: 0x24170f, roughness: 0.6, clearcoat: 0.35, clearcoatRoughness: 0.45, sheen: 0.3, sheenColor: new THREE.Color(0x6a4a30), side: THREE.DoubleSide });
    // moulded black pocket liners of a Chinese 8-ball table
    const linerMat = new THREE.MeshPhysicalMaterial({ color: 0x111113, roughness: 0.42, clearcoat: 0.5, clearcoatRoughness: 0.3, side: THREE.DoubleSide });
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xc9a24a, metalness: 1, roughness: 0.28 });
    const slateMat = new THREE.MeshStandardMaterial({ color: 0x2a2c2e, roughness: 0.9 });
    this.disposables.push(linerMat, bedTex.map, woodTex, darkWoodTex, bedMat, cushionMat, throatMat, railMat, bodyMat, leatherMat, brassMat, slateMat);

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
    const rail = new THREE.Mesh(railGeo, railMat);
    rail.castShadow = true;
    rail.receiveShadow = true;
    this.group.add(rail);

    // pocket fittings: leather-wrapped lips along the rail cut + bags
    const net = makeNet();
    this.disposables.push(net);
    const netMat = new THREE.MeshStandardMaterial({
      map: net,
      alphaTest: 0.45,
      transparent: false,
      side: THREE.DoubleSide,
      roughness: 0.9,
      color: 0xffffff,
    });
    const bagMat = spec.mode === 'nineball' ? leatherMat : netMat;
    this.disposables.push(netMat);
    // pocket liners: one moulded piece per cut — inner wall down into the drop, rolled lip, and a
    // thin flange lying on the rail top (leather on snooker, moulded black rubber on Chinese 8-ball,
    // leather with a brass edge on 9-ball)
    const linerFace = spec.mode === 'snooker' ? leatherMat : spec.mode === 'eightball' ? linerMat : leatherMat;
    const T = this.railTopY;
    const flange = spec.mode === 'snooker' ? 0.02 : 0.016;
    for (const a of arcs) {
      const span = a.a1 - a.a0;
      const R = a.r;
      const prof: [number, number][] = [
        [R - 0.0035, -0.05],
        [R - 0.0035, T - 0.012],
        [R - 0.0029, T - 0.0055],
        [R - 0.0012, T - 0.0012],
        [R + 0.0022, T + 0.0021],
        [R + 0.0065, T + 0.0029],
        [R + flange * 0.72, T + 0.0021],
        [R + flange * 0.94, T + 0.0008],
        [R + flange, T - 0.0006],
      ];
      // lathe angle φ: x = sin φ, z = cos φ → world angle θ = π/2 − φ
      const liner = new THREE.LatheGeometry(
        prof.map(([r, y]) => new THREE.Vector2(r, y)),
        Math.max(12, Math.round(span * 40)),
        Math.PI / 2 - a.a1,
        span,
      );
      liner.translate(a.cx, 0, a.cz);
      const mesh = new THREE.Mesh(liner, linerFace);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      if (spec.mode === 'nineball') {
        const edge = new THREE.LatheGeometry(
          [new THREE.Vector2(R + flange - 0.0004, T - 0.0012), new THREE.Vector2(R + flange + 0.0022, T + 0.0006), new THREE.Vector2(R + flange + 0.0034, T - 0.0012)],
          Math.max(12, Math.round(span * 40)),
          Math.PI / 2 - a.a1,
          span,
        );
        edge.translate(a.cx, 0, a.cz);
        this.group.add(new THREE.Mesh(edge, brassMat));
      }
    }
    for (const p of geom.pockets) {
      const r = p.r;
      const pts = [
        new THREE.Vector2(r * 0.98, -0.045),
        new THREE.Vector2(r * 1.08, -0.07),
        new THREE.Vector2(r * 1.12, -0.11),
        new THREE.Vector2(r * 0.95, -0.16),
        new THREE.Vector2(r * 0.55, -0.19),
        new THREE.Vector2(0.001, -0.198),
      ];
      const bag = new THREE.Mesh(new THREE.LatheGeometry(pts, 40), bagMat);
      bag.position.set(p.x, 0, p.z);
      bag.castShadow = spec.mode === 'nineball';
      this.group.add(bag);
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
    // hollow frame (the pocket bags hang inside it)
    let inX = X0 + 0.06;
    let inZ = Z0 + 0.06;
    for (const p of geom.pockets) {
      inX = Math.max(inX, Math.abs(p.x) + p.r * 1.15 + 0.006);
      inZ = Math.max(inZ, Math.abs(p.z) + p.r * 1.15 + 0.006);
    }
    inX = Math.min(inX, OX - 0.03);
    inZ = Math.min(inZ, OZ - 0.03);
    const frameShape = new THREE.Shape();
    const fx = OX - 0.015;
    const fz = OZ - 0.015;
    const rr = 0.04;
    frameShape.moveTo(-fx + rr, -fz);
    frameShape.lineTo(fx - rr, -fz);
    frameShape.quadraticCurveTo(fx, -fz, fx, -fz + rr);
    frameShape.lineTo(fx, fz - rr);
    frameShape.quadraticCurveTo(fx, fz, fx - rr, fz);
    frameShape.lineTo(-fx + rr, fz);
    frameShape.quadraticCurveTo(-fx, fz, -fx, fz - rr);
    frameShape.lineTo(-fx, -fz + rr);
    frameShape.quadraticCurveTo(-fx, -fz, -fx + rr, -fz);
    const inner = new THREE.Path();
    inner.moveTo(-inX, -inZ);
    inner.lineTo(-inX, inZ);
    inner.lineTo(inX, inZ);
    inner.lineTo(inX, -inZ);
    inner.closePath();
    frameShape.holes.push(inner);
    const frameGeo = new THREE.ExtrudeGeometry(frameShape, { depth: bodyH, bevelEnabled: false, curveSegments: 8 });
    frameGeo.rotateX(-Math.PI / 2);
    frameGeo.translate(0, bodyTop - bodyH, 0);
    const body = new THREE.Mesh(frameGeo, bodyMat);
    body.castShadow = true;
    body.receiveShadow = true;
    this.group.add(body);
    // dark underside: slate support and the inside of the frame
    const under = new THREE.Mesh(new THREE.BoxGeometry(2 * inX, 0.02, 2 * inZ), slateMat);
    under.position.y = bodyTop - bodyH + 0.02;
    this.group.add(under);
    // base moulding and a slim bead under the rail: layered edges catch the spotlight like a
    // real cabinet, instead of one flat slab
    const moulding = new THREE.Mesh(new RoundedBoxGeometry(2 * OX + 0.006, 0.028, 2 * OZ + 0.006, 3, 0.011), railMat);
    moulding.position.y = bodyTop - bodyH + 0.012;
    moulding.castShadow = true;
    this.group.add(moulding);
    const bead = new THREE.Mesh(new RoundedBoxGeometry(2 * OX - 0.012, 0.012, 2 * OZ - 0.012, 3, 0.005), railMat);
    bead.position.y = bodyTop - 0.004;
    this.group.add(bead);
    // recessed apron panels: a darker inset on each long side and end
    const panelMat = new THREE.MeshPhysicalMaterial({ map: darkWoodTex, color: 0x9a8a80, roughness: 0.55, clearcoat: 0.2, clearcoatRoughness: 0.35, envMapIntensity: 0.35 });
    this.disposables.push(panelMat);
    const ph = bodyH * 0.52;
    const py = bodyTop - bodyH / 2 + 0.004;
    const legInsetX = OX - 0.16;
    const sideLen = spec.mode === 'snooker' ? (2 * legInsetX) / 3 - 0.2 : 2 * legInsetX - 0.3;
    const sideXs = spec.mode === 'snooker' ? [-(2 * legInsetX) / 3, 0, (2 * legInsetX) / 3] : [0];
    for (const sz of [-1, 1])
      for (const x of sideXs) {
        const pnl = new THREE.Mesh(new RoundedBoxGeometry(sideLen, ph, 0.008, 2, 0.003), panelMat);
        pnl.position.set(x, py, sz * (OZ - 0.012));
        this.group.add(pnl);
      }
    for (const sx of [-1, 1]) {
      const pnl = new THREE.Mesh(new RoundedBoxGeometry(0.008, ph, 2 * OZ - 0.34, 2, 0.003), panelMat);
      pnl.position.set(sx * (OX - 0.012), py, 0);
      this.group.add(pnl);
    }
    if (spec.mode === 'nineball') {
      // brass corner plates (classic American styling)
      for (const sx of [-1, 1])
        for (const sz of [-1, 1]) {
          const cap = new THREE.Mesh(new RoundedBoxGeometry(0.06, bodyH * 0.86, 0.06, 3, 0.012), brassMat);
          cap.position.set(sx * (OX - 0.026), bodyTop - bodyH / 2, sz * (OZ - 0.026));
          this.group.add(cap);
        }
    }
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
      L(0.046 * thick, 0.08);
      L(0.041 * thick, 0.12);
      L(0.058 * thick, 0.2);
      L(0.067 * thick, 0.28);
      L(0.064 * thick, 0.34);
      L(0.05 * thick, 0.46);
      L(0.044 * thick, 0.6);
      L(0.047 * thick, 0.7);
      L(0.058 * thick, 0.76);
      L(0.047 * thick, 0.82);
      L(0.054 * thick, 0.9);
      L(0.066 * thick, 0.95);
      L(0.066 * thick, 1);
      L(0.001, 1);
      legGeo = new THREE.LatheGeometry(legProfile, 40);
    }
    const footGeo = new THREE.CylinderGeometry(0.032, 0.036, 0.03, 24);
    footGeo.translate(0, floorY + 0.015, 0);
    for (const fx of legXs)
      for (const sz of [-1, 1]) {
        const leg = new THREE.Mesh(legGeo, legMat);
        leg.position.set(fx * (OX - 0.16), 0, sz * (OZ - 0.14));
        leg.castShadow = true;
        leg.receiveShadow = true;
        this.group.add(leg);
        const foot = new THREE.Mesh(footGeo, footMat);
        foot.position.copy(leg.position);
        this.group.add(foot);
      }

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
