/** One device's page. Everything below is plain SQL or Drizzle against the local database; the library syncs it. */
import { eq } from "drizzle-orm";
import { drizzleFor } from "../src/client/drizzle.ts";
import { openDeltaWeb } from "../src/client/web/leader.ts";
import { shape } from "../src/schema/index.ts";
import { card } from "./schema.ts";

const q = new URLSearchParams(location.search);
const device = q.get("device") ?? "A", user = q.get("user") ?? "alice", role = q.get("role") ?? "member", board = q.get("board") ?? "demo";
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const clock = () => new Date().toLocaleTimeString([], { hour12: false });

type CardRow = { id: string; title: string; status: string; assignee: string | null; created_by: string };
const cardsBody = document.querySelector<HTMLElement>("#cards tbody")!;
const logBody = document.querySelector<HTMLElement>("#log tbody")!;

$("dev").textContent = "Device " + device;
$("user").textContent = `${user} (${role})`;

const dd = await openDeltaWeb({
  name: "board-" + device,
  createWorker: () => new Worker("owner.js?" + new URLSearchParams({ device, user, role, ...(q.get("net") ? { net: q.get("net")! } : {}) }), { type: "module" }),
  beatMs: 1000, staleMs: 4000,
});
const h = await dd.use(board, [shape(card).named("cards").toSub(), { id: "conflicts", table: "dd_conflict" }]);
const db = drizzleFor(h);

// ---- status ------------------------------------------------------------------------------------------------------------
const label = { live: "Online", syncing: "Syncing", offline: "Offline" } as const;
const setStatus = (s: keyof typeof label) => { const el = $("status"); el.textContent = label[s]; el.className = "pill " + s; };
setStatus((await h.info()).status);
h.onStatus(setStatus);
const refreshInfo = async () => { const i = await h.info(); $("pending").textContent = String(i.pending); $("role").textContent = dd.role === "leader" ? "database owner" : "follower tab"; };
setInterval(refreshInfo, 400); void refreshInfo();

// ---- network switch (demo only: the owner Worker closes the socket and refuses new ones) ------------------------------
const net = new BroadcastChannel("demo-net:" + device);
let offline = false;
$("net").addEventListener("click", () => {
  offline = !offline;
  net.postMessage({ offline });
  $("net").textContent = offline ? "Go online" : "Go offline";
});
setInterval(() => net.postMessage({ offline }), 1000);   // a new owner Worker (another tab took over) learns the switch too
const conn = document.getElementById("conn") as HTMLUListElement;
let lastLog = "", lastCount = 0;
net.onmessage = (e) => {
  const m = e.data?.log as string | undefined;
  if (!m) return;
  if (m === lastLog && conn.firstElementChild) { lastCount++; conn.firstElementChild.textContent = `${clock()}  ${m}  x${lastCount}`; return; }
  lastLog = m; lastCount = 1;
  const li = document.createElement("li");
  li.setAttribute("data-testid", "conn-item");
  li.textContent = `${clock()}  ${m}`;
  conn.insertBefore(li, conn.firstChild);
  while (conn.children.length > 10) conn.lastElementChild!.remove();
};

// ---- cards ------------------------------------------------------------------------------------------------------------
let rows: CardRow[] = [];
const editing = () => cardsBody.contains(document.activeElement) && !!document.activeElement?.matches("input");
function paintCards() {
  $("count").textContent = String(rows.length);
  if (!rows.length) { cardsBody.innerHTML = `<tr><td colspan="5" class="empty">No cards</td></tr>`; return; }
  cardsBody.innerHTML = rows.slice(0, 200).map((r) => `<tr data-id="${esc(r.id)}" data-title="${esc(r.title)}" data-testid="card">
    <td><input class="t-title" value="${esc(r.title)}"></td>
    <td><select class="t-status">${["open", "doing", "done"].map((s) => `<option${s === r.status ? " selected" : ""}>${s}</option>`).join("")}</select></td>
    <td><input class="t-assignee" value="${esc(r.assignee)}" placeholder="none"></td>
    <td class="by">${esc(r.created_by)}</td>
    <td><button class="t-del" type="button">Delete</button></td></tr>`).join("")
    + (rows.length > 200 ? `<tr><td colspan="5" class="empty">Showing 200 of ${rows.length}</td></tr>` : "");
}
h.observe<CardRow>("SELECT id, title, status, assignee, created_by FROM card ORDER BY title COLLATE NOCASE", [], (r) => { rows = r; $("count").textContent = String(r.length); if (!editing()) paintCards(); });
cardsBody.addEventListener("focusout", () => setTimeout(() => { if (!editing()) paintCards(); }, 0));

const note = (t: string) => { $("note").textContent = t; };
async function run(what: string, fn: () => Promise<unknown>) {
  const t0 = performance.now();
  try { await fn(); note(`${what}: ${Math.round(performance.now() - t0)} ms locally`); }
  catch (e) { const m = e instanceof Error ? (e.cause instanceof Error ? e.cause.message : e.message) : String(e); pushRej({ reason: "local", detail: m, tables: ["card"] }); }
}

$("add").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>("title"), title = input.value.trim();
  if (!title) return;
  input.value = "";
  void run("Add", () => db.insert(card).values({ id: crypto.randomUUID(), title, createdBy: user }));
});
$("bulk").addEventListener("click", () => {
  const stamp = Date.now().toString(36);
  const values = Array.from({ length: 100 }, (_, i) => ({ id: crypto.randomUUID(), title: `Bulk ${device} ${stamp} ${String(i + 1).padStart(3, "0")}`, createdBy: user }));
  void run("Add 100", () => db.insert(card).values(values));
});
cardsBody.addEventListener("change", (e) => {
  const el = e.target as HTMLInputElement | HTMLSelectElement, tr = el.closest("tr");
  const id = tr?.dataset.id;
  if (!id) return;
  if (el.classList.contains("t-title")) void run("Rename", () => db.update(card).set({ title: el.value.trim() }).where(eq(card.id, id)));
  else if (el.classList.contains("t-status")) void run("Status", () => db.update(card).set({ status: el.value }).where(eq(card.id, id)));
  else if (el.classList.contains("t-assignee")) void run("Assign", () => db.update(card).set({ assignee: el.value.trim() || null }).where(eq(card.id, id)));
});
cardsBody.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest(".t-del");
  const id = btn?.closest("tr")?.dataset.id;
  if (id) void run("Delete", () => db.delete(card).where(eq(card.id, id)));
});

// ---- rejections and the conflict log ------------------------------------------------------------------------------------
const rej = document.getElementById("rej") as HTMLUListElement;
function pushRej(r: { reason: string; detail?: string; tables?: string[] }) {
  const li = document.createElement("li");
  li.dataset.testid = "rej-item";
  li.setAttribute("data-testid", "rej-item");
  li.dataset.reason = r.reason;
  li.innerHTML = `<b>${esc(r.reason)}</b> ${esc(r.detail ?? "")} <span class="note">${clock()}</span>`;
  rej.insertBefore(li, rej.firstChild);
  while (rej.children.length > 8) rej.lastElementChild!.remove();
}
h.onRejected((r) => pushRej(r));

type LogRow = { user_id: string | null; op: string | null; reason: string; detail: string | null; attempted_at: number };
h.observe<LogRow>("SELECT user_id, op, reason, detail, attempted_at FROM dd_conflict ORDER BY attempted_at DESC LIMIT 20", [], (r) => {
  logBody.innerHTML = r.length
    ? r.map((x) => `<tr data-testid="log-row" data-reason="${esc(x.reason)}"><td>${new Date(x.attempted_at).toLocaleTimeString([], { hour12: false })}</td><td>${esc(x.user_id)}</td><td>${esc(x.op)}</td><td>${esc(x.reason)}</td><td>${esc(x.detail)}</td></tr>`).join("")
    : `<tr><td colspan="5" class="empty">Empty</td></tr>`;
});
document.title = "ready " + device;
