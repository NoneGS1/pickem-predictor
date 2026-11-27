import { computeBatched, type SimMessage, type SimRequest } from "./worker-api";

const post = (m: SimMessage) => (self as unknown as Worker).postMessage(m);
let latest = 0;
self.onmessage = async (e: MessageEvent<SimRequest>) => {
  const req = e.data;
  latest = req.id;
  try {
    const r = await computeBatched(req, "worker",
      p => post({ kind: "progress", id: req.id, progress: p }),
      () => new Promise(res => setTimeout(res, 0)),   // lets a newer request arrive
      () => latest !== req.id);
    if (r) post({ kind: "done", ...r });
  } catch (err) {
    post({ kind: "done", id: req.id, error: String(err), summary: [], picks: [], bracket: null, ms: 0, runs: 0, where: "worker" });
  }
};
post({ kind: "ready" });
