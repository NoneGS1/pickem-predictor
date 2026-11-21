import { compute, type SimRequest } from "./worker-api";

self.onmessage = (e: MessageEvent<SimRequest>) => {
  try { (self as unknown as Worker).postMessage(compute(e.data)); }
  catch (err) {
    (self as unknown as Worker).postMessage({ id: e.data.id, error: String(err), summary: [], picks: [], bracket: null, ms: 0, runs: 0 });
  }
};
