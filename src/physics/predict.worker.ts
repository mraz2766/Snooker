import { runRequest, type PredictRequest } from './predictWire';

// Aim-guide prediction off the main thread: a full physics run of the shot per request.
self.onmessage = (e: MessageEvent<PredictRequest>) => {
  (self as unknown as Worker).postMessage(runRequest(e.data));
};
