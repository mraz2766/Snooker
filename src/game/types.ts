import type { Pt } from './shotRules';

export type State = 'menu' | 'opening' | 'placing' | 'aim' | 'charge' | 'stroke' | 'running' | 'frameover' | 'replay' | 'arrange';

export const DEG = Math.PI / 180;

export type FocusKind = 'bank' | 'combo' | 'kick' | 'plain';

/** What the aim guide shows: kind of shot and the points that should stay in view. */
export interface GuideFocus {
  kind: FocusKind;
  pts: Pt[];
}

/** Camera framing for the running shot, fitted to the predicted ball paths. */
export interface ShotFrame {
  cx: number;
  cz: number;
  dist: number;
  pitch: number;
  fx: number;
  fz: number;
  pockets?: Pt[];
}
