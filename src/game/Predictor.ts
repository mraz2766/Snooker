import type { Simulator, StrikeParams } from '../physics/Simulator';
import type { GameMode } from '../physics/specs';
import { packSim, runRequestInSlices, type PredictRequest, type WirePrediction } from '../physics/predictWire';
import type { GuidePrediction } from './GuideController';

function unwire(w: WirePrediction): GuidePrediction {
  return { paths: new Map(w.paths), events: w.events, firstHit: w.firstHit, firstHitEvent: w.firstHitEvent, final: new Map(w.final) };
}

/**
 * Runs the aim-guide prediction in a Web Worker so aiming never stalls the frame. One request is
 * in flight at a time; the newest wanted shot is sent as soon as the worker is free, so the guide
 * always converges on the current aim. Falls back to the main thread when workers are missing.
 */
export class Predictor {
  latest: GuidePrediction | null = null;
  /** bumps whenever a new prediction lands */
  version = 0;
  private worker: Worker | null = null;
  private busy = false;
  private sentAt = 0;
  private sent: PredictRequest | null = null;
  private fallbackFrame = 0;
  private seq = 0;
  private pending: PredictRequest | null = null;
  /** ids up to this one were requested before the last reset */
  private floor = 0;

  constructor() {
    try {
      this.worker = new Worker(new URL('../physics/predict.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent<WirePrediction>) => this.land(e.data);
      this.worker.onerror = () => {
        this.worker?.terminate();
        this.worker = null;
        this.busy = false;
        const newest = this.pending ?? this.sent;
        this.pending = null;
        if (newest && newest.id > this.floor) this.send(newest);
      };
    } catch {
      this.worker = null;
    }
  }

  get usingWorker(): boolean {
    return !!this.worker;
  }

  /** Ask for the prediction of `params` on the current table. */
  request(mode: GameMode, sim: Simulator, params: StrikeParams, maxTime = 8): void {
    const req: PredictRequest = { id: ++this.seq, mode, ...packSim(sim), params, maxTime };
    if (this.busy) {
      if (!this.worker || performance.now() - this.sentAt < 1500) {
        this.pending = req;
        return;
      }
      this.worker.terminate();
      this.worker = null;
      this.pending = null;
    }
    this.send(req);
  }

  /** Forget the current prediction (new shot, new table). */
  reset(): void {
    if (this.fallbackFrame) {
      cancelAnimationFrame(this.fallbackFrame);
      this.fallbackFrame = 0;
      this.busy = false;
    }
    this.latest = null;
    this.pending = null;
    this.floor = this.seq;
  }

  private send(req: PredictRequest): void {
    this.busy = true;
    this.sentAt = performance.now();
    this.sent = req;
    if (this.worker) {
      this.worker.postMessage(req);
      return;
    }
    const task = runRequestInSlices(req);
    const tick = () => {
      const until = performance.now() + 3;
      do {
        const step = task.next();
        if (step.done) {
          this.fallbackFrame = 0;
          this.land(step.value);
          return;
        }
      } while (performance.now() < until);
      this.fallbackFrame = requestAnimationFrame(tick);
    };
    this.fallbackFrame = requestAnimationFrame(tick);
  }

  private land(w: WirePrediction): void {
    this.busy = false;
    // results from before a reset belong to a table that has since changed
    if (w.id > this.floor) {
      this.latest = unwire(w);
      this.version++;
    }
    if (this.pending) {
      const p = this.pending;
      this.pending = null;
      this.send(p);
    }
  }

  dispose(): void {
    this.reset();
    this.worker?.terminate();
  }
}
