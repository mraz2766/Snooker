import { analysePath, type BallPath, type Prediction } from '../physics/predict';
import type { Simulator } from '../physics/Simulator';
import type { GuideLine, GuideMarker } from '../render/AimGuide';
import { ballName, type RulesEngine } from '../rules/types';
import { t } from '../i18n';
import { isBankContact, type Pt } from './shotRules';
import type { FocusKind, GuideFocus } from './types';

/** How much the aim guide shows. */
export type GuideLevel = 'full' | 'short' | 'off';

/** The prediction fields the guide reads (a worker result has no simulator attached). */
export type GuidePrediction = Pick<Prediction, 'paths' | 'events' | 'firstHit' | 'firstHitEvent' | 'final'>;

export interface GuideTag extends Pt {
  text: string;
  kind: 'pot' | 'miss' | 'foul' | 'info';
}

export interface GuideView {
  lines: GuideLine[];
  markers: GuideMarker[];
  ghost: (Pt & { color: number }) | null;
  contact: (Pt & { color: number }) | null;
  /** pocket id → glow colour */
  pockets: [number, number][];
  tag: GuideTag | null;
  focus: GuideFocus;
  /** pocket the guide predicts the target ball drops in (−1 if none) */
  potPocket: number;
  /** ball id the guide predicts goes in (−1 if none) */
  potBall: number;
}

// colour language: white = your cue, green = goes in, amber = misses, red = foul,
// pale blue = where the cue ball travels afterwards
const C = { cue: 0xffffff, pot: 0x5cf2a0, miss: 0xffc857, foul: 0xff5a4f, path: 0x9fd4ff, chain: 0xe8edf2 };

/**
 * Turn an exact physics prediction into what the aim guide draws: cue-ball path, ghost ball,
 * object-ball line, bounce ticks, pocket glow and the verdict tag. `short` draws only the first
 * leg of each line and no verdict, for players who want a lighter assist.
 */
export function buildGuide(sim: Simulator, rules: RulesEngine, pred: GuidePrediction, level: GuideLevel): GuideView {
  const R = sim.spec.R;
  const table = sim.table;
  const bank = (x: number, z: number, pocket = -1) => isBankContact(table, R, x, z, pocket);
  const lines: GuideLine[] = [];
  const markers: GuideMarker[] = [];
  const pockets: [number, number][] = [];
  let ghost: GuideView['ghost'] = null;
  let contact: GuideView['contact'] = null;
  let potPocket = -1;
  let potBall = -1;
  const ptAt = (p: BallPath, c: number) => ({ x: p.pts[p.contacts[c] * 2], z: p.pts[p.contacts[c] * 2 + 1] });
  /**
   * Walk a ball's path from contact `fromC` (−1 = its start) until it meets another ball, is
   * potted, or has made `maxCushions` cushion contacts; trims to `maxLen` metres.
   */
  const walk = (p: BallPath, fromC: number, maxCushions: number, maxLen: number, bounceColor: number | null) => {
    let endC = -1;
    let partner = -1;
    let cushions = 0;
    for (let k = fromC + 1; k < p.contacts.length; k++) {
      if (p.partners[k] >= 0) {
        endC = k;
        partner = p.partners[k];
        break;
      }
      // rattling in a pocket mouth doesn't use up the cushion budget
      const cp0 = ptAt(p, k);
      if (!bank(cp0.x, cp0.z)) continue;
      cushions++;
      if (cushions > maxCushions) {
        endC = k;
        break;
      }
    }
    const a = fromC < 0 ? 0 : p.contacts[fromC];
    const b = endC >= 0 ? p.contacts[endC] : p.pts.length / 2 - 1;
    const raw = p.pts.slice(a * 2, b * 2 + 2);
    const out = [raw[0], raw[1]];
    let len = 0;
    let truncated = false;
    const along: number[] = [0];
    for (let i = 2; i < raw.length; i += 2) {
      const sl = Math.hypot(raw[i] - raw[i - 2], raw[i + 1] - raw[i - 1]);
      if (len + sl > maxLen) {
        const k = (maxLen - len) / sl;
        out.push(raw[i - 2] + (raw[i] - raw[i - 2]) * k, raw[i - 1] + (raw[i + 1] - raw[i - 1]) * k);
        truncated = true;
        len = maxLen;
        break;
      }
      len += sl;
      along.push(len);
      out.push(raw[i], raw[i + 1]);
    }
    let banks = 0;
    const last = endC >= 0 ? endC : p.contacts.length;
    for (let k = fromC + 1; k < last; k++) {
      if (p.partners[k] >= 0) continue;
      const idx = p.contacts[k] - a;
      if (idx >= along.length) continue; // beyond the drawn part
      // touching a jaw on the way into the pocket is not a bank
      const bp = ptAt(p, k);
      if (!bank(bp.x, bp.z, p.potted)) continue;
      banks++;
      if (bounceColor !== null) markers.push({ ...ptAt(p, k), kind: 'bounce', color: bounceColor });
    }
    const potted = endC < 0 && !truncated && p.potted >= 0;
    return { pts: out, partner, endC, banks, potted, truncated, end: { x: out[out.length - 2], z: out[out.length - 1] } };
  };
  const lightPocket = (id: number, color: number) => {
    if (id >= 0) pockets.push([id, color]);
  };
  let tag: GuideTag | null = null;
  let focusKind: FocusKind = 'plain';
  const focusPts: Pt[] = [];
  const addPts = (pts: number[]) => {
    for (let i = 0; i < pts.length; i += 2) focusPts.push({ x: pts[i], z: pts[i + 1] });
  };
  const cp = pred.paths.get(0);
  const fh = pred.firstHitEvent;
  const kb = cp ? cp.partners.findIndex((x) => x >= 0) : -1;
  const cuePotted = !!cp && cp.potted >= 0;
  const short = level === 'short';
  const empty = { lines, markers, ghost, contact, pockets, tag, focus: { kind: focusKind, pts: focusPts }, potPocket, potBall };
  if (!cp) return empty;

  if (fh && pred.firstHit !== null && kb >= 0) {
    const legal = rules.isLegalFirst(pred.firstHit);
    // 1. cue line to the ghost ball (through cushions when kicking)
    const cue = walk(cp, -1, short ? 1 : 4, short ? 2.2 : 6, short ? null : C.cue);
    const kick = cue.banks > 0;
    lines.push({ pts: cue.pts, color: C.cue, width: 2.2, opacity: 0.95, halo: true });
    if (kick && !short) {
      focusKind = 'kick';
      addPts(cue.pts);
    }
    const gx = fh.a === 0 ? fh.ax : fh.bx;
    const gz = fh.a === 0 ? fh.az : fh.bz;
    const ox = fh.a === 0 ? fh.bx : fh.ax;
    const oz = fh.a === 0 ? fh.bz : fh.az;
    ghost = { x: gx, z: gz, color: legal ? 0xffffff : C.foul };
    contact = { x: (gx + ox) / 2, z: (gz + oz) / 2, color: legal ? 0xffffff : C.foul };
    const op = pred.paths.get(pred.firstHit);

    focusPts.push({ x: sim.balls[0].x, z: sim.balls[0].z }, { x: ox, z: oz });
    if (op) {
      // Keep a direct pot or plausible cut in view even when the player hides the guide lines.
      const pocket = op.potted >= 0 ? table.pockets[op.potted] : table.pockets.find((pk) => {
        const dx = pk.x - ox;
        const dz = pk.z - oz;
        const along = (ox - gx) * dx + (oz - gz) * dz;
        const across = Math.abs((ox - gx) * dz - (oz - gz) * dx);
        return along > 0 && across < 0.12 * along;
      });
      if (pocket) focusPts.push(pocket);
    }
    if (short) {
      // first leg only: which way the object ball and the cue ball set off, no verdict
      if (op) {
        const ci = op.partners.indexOf(0);
        const o = walk(op, ci, 0, 0.32, null);
        lines.push({ pts: o.pts, color: legal ? C.chain : C.foul, width: 2.2, opacity: 0.9, halo: true });
      }
      const after = walk(cp, kb, 0, 0.22, null);
      lines.push({ pts: after.pts, color: C.path, width: 1.8, opacity: 0.8, dashed: true, fade: true });
      if (!legal) tag = { x: gx, z: gz, text: t('g.wrong', { n: ballName(rules.balls[pred.firstHit]) }), kind: 'foul' };
      return { lines, markers, ghost, contact, pockets, tag, focus: { kind: 'plain', pts: focusPts }, potPocket, potBall };
    }

    // 2. object ball (and, for a combination, the ball it sends)
    let target = pred.firstHit;
    let tgt: ReturnType<typeof walk> | null = null;
    let combo = false;
    if (op) {
      const ci = op.partners.indexOf(0);
      const o = walk(op, ci, 3, 3, null);
      if (o.partner > 0) {
        const q = pred.paths.get(o.partner);
        const qi = q ? q.partners.indexOf(op.id) : -1;
        if (q && qi >= 0) {
          const qw = walk(q, qi, 3, 3, null);
          combo = qw.potted;
          if (combo) {
            lines.push({ pts: o.pts, color: C.chain, width: 2, opacity: 0.85, halo: true });
            walk(op, ci, 3, 3, C.chain);
            target = o.partner;
            tgt = walk(q, qi, 3, 3, C.pot);
          }
        }
      }
      if (!combo) {
        tgt = walk(op, ci, 3, 3, null);
        // a miss only needs its first leg: three cushions of amber line is clutter
        if (!tgt.potted) tgt = walk(op, ci, 1, 1.5, null);
      }
      if (tgt) {
        const ok = tgt.potted && legal && !cuePotted;
        const col = !legal ? C.foul : tgt.potted ? C.pot : C.miss;
        lines.push({ pts: tgt.pts, color: col, width: 2.4, opacity: 0.95, halo: true });
        if (combo || tgt.banks > 0) {
          focusKind = combo ? 'combo' : 'bank';
          focusPts.push({ x: gx, z: gz });
          if (combo) addPts(o.pts);
          addPts(tgt.pts);
        } else if (focusKind === 'kick') addPts(tgt.pts.slice(-2));
        // re-walk only for the bounce ticks in the right colour (combo already did it)
        if (!combo) walk(op, ci, tgt.potted ? 3 : 1, tgt.potted ? 3 : 1.5, col);
        const tp = pred.paths.get(target)!;
        if (tgt.potted) lightPocket(tp.potted, ok ? C.pot : C.foul);
        if (tp.potted >= 0) {
          potPocket = tp.potted;
          potBall = target;
        }
        if (legal) {
          const prefix = kick ? t('g.kick') : '';
          if (tgt.potted) {
            const pk = table.pockets[tp.potted];
            const text = combo ? t('g.combo') : tgt.banks > 0 ? t('g.bank') : t('g.pot');
            tag = { x: pk.x, z: pk.z, text: prefix + text, kind: 'pot' };
          } else if (tp.potted >= 0) {
            // goes in beyond the drawn line (after a kiss or more cushions): still a pot
            const pk = table.pockets[tp.potted];
            const from = tp.partners.indexOf(combo ? op.id : 0);
            const banked = tp.contacts.some((c, k) => k > from && tp.partners[k] < 0 && bank(tp.pts[c * 2], tp.pts[c * 2 + 1], tp.potted));
            lightPocket(tp.potted, C.pot);
            if (banked && focusKind === 'plain') focusKind = 'bank';
            tag = { x: pk.x, z: pk.z, text: prefix + t(banked ? 'g.bank' : 'g.pot'), kind: 'pot' };
          } else {
            const v = analysePath(sim, tp, pred.events);
            const pk = table.pockets[v.pocket];
            // pin a near miss to the pocket it misses, so the number reads against the target
            if (v.hitJaw && pk) tag = { x: pk.x, z: pk.z, text: prefix + t('g.jaw'), kind: 'miss' };
            else if (v.missBy < 0.08 && pk) {
              tag = { x: pk.x, z: pk.z, text: prefix + t('g.miss', { cm: (v.missBy * 100).toFixed(1) }), kind: 'miss' };
              lightPocket(v.pocket, C.miss);
            } else tag = { ...tgt.end, text: prefix + t('g.safe'), kind: 'info' };
          }
        } else {
          tag = { x: gx, z: gz, text: t('g.wrong', { n: ballName(rules.balls[pred.firstHit]) }), kind: 'foul' };
        }
      }
    }

    // 3. cue ball after contact: where it goes (position play), fading, with its stop ring
    const after = walk(cp, kb, 3, 1.8, null);
    const col = cuePotted ? C.foul : C.path;
    // a scratch stays solid red to the pocket; a normal path fades out as it gets less certain
    if (cuePotted) lines.push({ pts: after.pts, color: col, width: 2, opacity: 0.95, dashed: true, halo: true });
    else lines.push({ pts: after.pts, color: col, width: 1.8, opacity: 0.85, dashed: true, fade: true });
    if (cuePotted && after.potted) {
      lightPocket(cp.potted, C.foul);
      const pk = table.pockets[cp.potted];
      tag = { x: pk.x, z: pk.z, text: t('g.scratch'), kind: 'foul' };
    } else if (!after.truncated && after.endC < 0) {
      const f = pred.final.get(0);
      if (f && f.state === 'table') markers.push({ x: f.x, z: f.z, kind: 'stop', color: C.path });
    }
  } else {
    // no ball will be hit: show the cue ball's course in amber
    const cue = walk(cp, -1, short ? 1 : 3, short ? 1.2 : 2.6, short ? null : C.miss);
    lines.push({ pts: cue.pts, color: cuePotted ? C.foul : C.miss, width: 2.2, opacity: 0.9, halo: true });
    if (cuePotted && !short) {
      lightPocket(cp.potted, C.foul);
      const pk = table.pockets[cp.potted];
      tag = { x: pk.x, z: pk.z, text: t('g.scratch'), kind: 'foul' };
    } else if (!short) tag = { ...cue.end, text: t('g.none'), kind: 'foul' };
  }
  // the pocket (or wherever the tag sits) must be in view too
  if (tag && (focusKind !== 'plain' || tag.kind === 'pot' || tag.kind === 'miss')) focusPts.push({ x: tag.x, z: tag.z });
  return { lines, markers, ghost, contact, pockets, tag, focus: { kind: focusKind, pts: focusPts }, potPocket, potBall };
}
