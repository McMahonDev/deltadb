/** Page: owns the sockets (one per scope) and hands received frames to the worker, which owns the databases. */
const worker = new Worker("./worker.js", { type: "module" });
let next = 1;
const waiting = new Map<number, { ok: (v: any) => void; err: (e: Error) => void }>();
worker.onmessage = (ev) => { const w = waiting.get(ev.data.id); if (!w) return; waiting.delete(ev.data.id); ev.data.ok ? w.ok(ev.data.result) : w.err(new Error(ev.data.error)); };
const call = (op: string, arg?: unknown) => new Promise<any>((ok, err) => { const id = next++; waiting.set(id, { ok, err }); worker.postMessage({ id, op, arg }); });

const sockets: WebSocket[] = [];
/** Connect one scope: hello with what the local database has, wait for the sync to finish, apply it, report timings. */
async function connect(i: number, name: string, base: string, key: string, last: { lastSeq: number | null; epoch: string | null }, subs: unknown[]) {
  const t0 = performance.now();
  return new Promise<any>((resolve, reject) => {
    const ws = new WebSocket(`${base.replace("http", "ws")}/ws/${name}?token=${encodeURIComponent("alice:manager:t1")}&key=${encodeURIComponent(key)}`);
    sockets.push(ws);
    let tOpen = 0, bytes = 0; const frames: any[] = [];
    ws.onopen = () => { tOpen = performance.now() - t0; ws.send(JSON.stringify({ t: "hello", v: 1, clientId: "scope-spike-" + i, schema: 3, lastSeq: last.lastSeq, epoch: last.epoch, subs })); };
    ws.onerror = () => reject(new Error("socket error " + name));
    ws.onmessage = async (ev) => {
      const s = String(ev.data); bytes += s.length;
      const m = JSON.parse(s);
      if (m.t === "error") return reject(new Error(m.code));
      if (m.t !== "sync") return;
      frames.push(m);
      if (!m.done) return;
      const tSync = performance.now() - t0;
      let ap: any;
      try { ap = await call("apply", { name, frames }); } catch (e) { return reject(e); }
      resolve({ name, openMs: +tOpen.toFixed(0), syncMs: +tSync.toFixed(0), applyMs: ap.ms, liveMs: +(performance.now() - t0).toFixed(0), rows: ap.rows, kb: Math.round(bytes / 1024), mode: frames[0].mode });
    };
  });
}
Object.assign(window, { call, connect, closeSockets: () => { for (const s of sockets.splice(0)) s.close(); return true; } });
(window as any).ready = true;
