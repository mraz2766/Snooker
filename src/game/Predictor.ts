import type { Simulator, StrikeParams } from '../physics/Simulator';
import type { GameMode } from '../physics/specs';
import { packSim, runRequest, type PredictRequest, type WirePrediction } from '../physics/predictWire';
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
    if (!this.worker) {
      this.land(runRequest(req));
      return;
    }
    // a worker that never answered (crashed mid-run) must not block the guide forever
    if (this.busy && performance.now() - this.sentAt < 1500) {
      this.pending = req;
      return;
    }
    this.send(req);
  }

  /** Forget the current prediction (new shot, new table). */
  reset(): void {
    this.latest = null;
    this.pending = null;
    this.floor = this.seq;
  }

  private send(req: PredictRequest): void {
    this.busy = true;
    this.sentAt = performance.now();
    this.worker!.postMessage(req);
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
    this.worker?.terminate();
  }
}
