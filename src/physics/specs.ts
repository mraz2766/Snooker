/**
 * Real-world table, ball and cue specifications (SI units: metres, kilograms, seconds).
 *
 * Snooker: WPBSA 12 ft championship table, 52.5 mm balls.
 * Nine-ball: WPA 9 ft table, 57.15 mm balls.
 * Chinese eight-ball: CBSA 9 ft table (2540 × 1270 mm bed), 57.15 mm balls, tight rounded pockets.
 *
 * Friction / restitution values follow published measurements (Alciatore "Pool and Billiards
 * Physics Resources", Han 2005 cushion model, Mathavan et al. 2010, pooltool defaults).
 */
export type GameMode = 'snooker' | 'nineball' | 'eightball';

export interface TableSpec {
  mode: GameMode;
  /** Playing area between cushion noses. */
  playL: number;
  playW: number;
  /** Ball radius and mass. */
  R: number;
  m: number;
  /** Height of cushion nose contact point above the bed. */
  noseH: number;
  /** Height of top of cushion rubber / rail above the bed. */
  cushionTopH: number;
  /** Cushion depth from nose to wooden rail. */
  cushionDepth: number;
  /** Wooden rail width and visual height. */
  railW: number;
  /** Pocket mouth widths, measured between the (virtual, sharp) cushion-nose intersections. */
  cornerMouth: number;
  middleMouth: number;
  /** Mouth (jaw) angle between cushion face and jaw face, degrees. */
  cornerAngle: number;
  middleAngle: number;
  /** Fillet radius of the rounded jaw knuckles. */
  cornerKnuckle: number;
  middleKnuckle: number;
  /** Pocket drop hole radius and how far behind the mouth the hole edge starts (shelf). */
  cornerHoleR: number;
  middleHoleR: number;
  cornerShelf: number;
  middleShelf: number;
  /** Cloth sliding friction, rolling resistance, spinning (pivot) friction. */
  muS: number;
  muR: number;
  muSp: number;
  /** Ball-ball restitution and friction (speed-dependent: a + b * exp(-c * v)). */
  eBall: number;
  ballFricA: number;
  ballFricB: number;
  ballFricC: number;
  /** Cushion restitution at low speed, speed slope, friction. */
  eCushion: number;
  eCushionSlope: number;
  muCushion: number;
  /** Cue mass, shaft end-mass (governs squirt), tip restitution. */
  cueMass: number;
  cueEndMass: number;
  tipE: number;
  cueLength: number;
  tipRadius: number;
  /** Cue speed range mapped from power 0..1. */
  cueSpeedMin: number;
  cueSpeedMax: number;
  /** Miscue begins when tip offset exceeds this fraction of R. */
  miscueLimit: number;
  /** Bed surface height above the floor. */
  tableHeight: number;
  clothColor: string;
  clothDark: string;
  /** Snooker-specific markings. */
  baulkFromBottom: number;
  dRadius: number;
  blackFromTop: number;
}

export const GRAVITY = 9.81;

export const SNOOKER_SPEC: TableSpec = {
  mode: 'snooker',
  playL: 3.569,
  playW: 1.778,
  R: 0.02625,
  m: 0.142,
  noseH: 0.0363,
  cushionTopH: 0.044,
  cushionDepth: 0.05,
  railW: 0.115,
  cornerMouth: 0.088,
  middleMouth: 0.104,
  cornerAngle: 138,
  middleAngle: 98,
  cornerKnuckle: 0.012,
  middleKnuckle: 0.016,
  cornerHoleR: 0.046,
  middleHoleR: 0.05,
  cornerShelf: 0.006,
  middleShelf: 0.012,
  muS: 0.2,
  muR: 0.0085,
  muSp: 0.0117,
  eBall: 0.94,
  ballFricA: 0.00995,
  ballFricB: 0.108,
  ballFricC: 1.088,
  eCushion: 0.9,
  eCushionSlope: 0.035,
  muCushion: 0.22,
  cueMass: 0.5,
  cueEndMass: 0.012,
  tipE: 0.78,
  cueLength: 1.47,
  tipRadius: 0.0048,
  cueSpeedMin: 0.25,
  cueSpeedMax: 7.5,
  miscueLimit: 0.52,
  tableHeight: 0.86,
  clothColor: '#255e35',
  clothDark: '#0d4a1f',
  baulkFromBottom: 0.737,
  dRadius: 0.292,
  blackFromTop: 0.324,
};

export const NINEBALL_SPEC: TableSpec = {
  mode: 'nineball',
  playL: 2.54,
  playW: 1.27,
  R: 0.028575,
  m: 0.17,
  noseH: 0.0363,
  cushionTopH: 0.047,
  cushionDepth: 0.051,
  railW: 0.13,
  cornerMouth: 0.1143,
  middleMouth: 0.1302,
  cornerAngle: 142,
  middleAngle: 104,
  cornerKnuckle: 0.005,
  middleKnuckle: 0.006,
  cornerHoleR: 0.056,
  middleHoleR: 0.059,
  cornerShelf: 0.004,
  middleShelf: 0.01,
  muS: 0.2,
  muR: 0.01,
  muSp: 0.0127,
  eBall: 0.95,
  ballFricA: 0.00995,
  ballFricB: 0.108,
  ballFricC: 1.088,
  eCushion: 0.92,
  eCushionSlope: 0.035,
  muCushion: 0.2,
  cueMass: 0.54,
  cueEndMass: 0.01,
  tipE: 0.78,
  cueLength: 1.47,
  tipRadius: 0.0065,
  cueSpeedMin: 0.25,
  cueSpeedMax: 9.5,
  miscueLimit: 0.55,
  tableHeight: 0.79,
  clothColor: '#155a78',
  clothDark: '#0e4258',
  baulkFromBottom: 0.635,
  dRadius: 0.2,
  blackFromTop: 0.3,
};

/** Chinese eight-ball: pool balls on a table with snooker-style rounded, tight pockets. */
export const EIGHTBALL_SPEC: TableSpec = {
  ...NINEBALL_SPEC,
  mode: 'eightball',
  cushionTopH: 0.046,
  railW: 0.14,
  cornerMouth: 0.0875,
  middleMouth: 0.098,
  cornerAngle: 138,
  middleAngle: 100,
  cornerKnuckle: 0.013,
  middleKnuckle: 0.016,
  cornerHoleR: 0.05,
  middleHoleR: 0.053,
  cornerShelf: 0.006,
  middleShelf: 0.011,
  muR: 0.0095,
  eCushion: 0.9,
  muCushion: 0.21,
  tableHeight: 0.8,
  clothColor: '#1f5ca8',
  clothDark: '#174784',
};

export function specFor(mode: GameMode): TableSpec {
  return mode === 'snooker' ? SNOOKER_SPEC : mode === 'eightball' ? EIGHTBALL_SPEC : NINEBALL_SPEC;
}

/** Power 0..1 → cue speed (m/s). Slightly exponential for fine control of soft shots. */
export function cueSpeedFromPower(spec: TableSpec, p: number): number {
  const x = Math.min(1, Math.max(0, p));
  return spec.cueSpeedMin + (spec.cueSpeedMax - spec.cueSpeedMin) * Math.pow(x, 1.55);
}
