/**
 * A synthetic mailbox: accounts, folders and messages with the statistics that matter to windows (a few hundred thousand messages,
 * threads, dense recent mail, mostly-read old mail, a few labels, attachments), and NO real data: every name is invented from syllables,
 * every address is on the reserved `example.test` domain, every sentence is random words. Deterministic for a seed.
 */
import type { Row } from "../../src/core/db.ts";

export interface AccountSpec { id: string; address: string; name: string; messages: number }
export interface MailSpec { seed: number; accounts: AccountSpec[]; years: number; endAt: number }
export const DEFAULT_SPEC: MailSpec = {
  seed: 7, years: 12, endAt: Date.UTC(2026, 11, 14, 12),
  accounts: [
    { id: "work", address: "casey@work.example.test", name: "Work", messages: 120_000 },
    { id: "home", address: "casey@home.example.test", name: "Home", messages: 60_000 },
    { id: "old", address: "casey@old.example.test", name: "Old address", messages: 20_000 },
  ],
};
/** the same shape at another size (tests, browser runs) */
export const smallSpec = (total: number, seed = 7): MailSpec => ({ ...DEFAULT_SPEC, seed, accounts: DEFAULT_SPEC.accounts.map((a) => ({ ...a, messages: Math.round((a.messages / 200_000) * total) })) });

const DAY = 86_400_000;
function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const SYL = ["ka", "lo", "mi", "ra", "ten", "vo", "sul", "dar", "fen", "gri", "hal", "jun", "nor", "pel", "quin", "sar", "tov", "wex", "yar", "zim", "bel", "cor", "dun", "eld", "fal"];
const COMMON = ["invoice", "meeting", "schedule", "review", "budget", "travel", "project", "update", "report", "reminder", "lunch", "contract", "proposal", "feedback", "deadline", "agenda", "receipt", "welcome", "order", "shipping", "question", "draft", "notes", "launch", "photos", "weekend", "dinner", "payment", "account", "security"];
const FIRST = ["Ada", "Bo", "Cyra", "Dov", "Eli", "Fay", "Gus", "Hana", "Ivo", "Jun", "Kai", "Lena", "Milo", "Nia", "Otto", "Pia", "Quin", "Rhea", "Sol", "Tess"];
const LAST = ["Marlow", "Voss", "Tanaka", "Okafor", "Lindqvist", "Brandt", "Castell", "Duarte", "Everett", "Farouk", "Galvez", "Holloway"];
const LABELS = ["work", "family", "travel", "receipts", "newsletter", "later"];
const FOLDERS: Array<{ name: string; role: string; share: number }> = [
  { name: "Inbox", role: "inbox", share: 0.3 }, { name: "Archive", role: "archive", share: 0.45 }, { name: "Sent", role: "sent", share: 0.14 },
  { name: "Trash", role: "trash", share: 0.06 }, { name: "Spam", role: "spam", share: 0.03 }, { name: "Projects", role: "other", share: 0.02 },
];

export interface Mailbox { accounts: Row[]; mailboxes: Row[]; total: number }

export function mailboxPlan(spec: MailSpec): Mailbox {
  const accounts = spec.accounts.map((a) => ({ id: a.id, address: a.address, name: a.name, provider: "imap", window_days: 30, created_at: spec.endAt - spec.years * 365 * DAY }));
  const mailboxes = spec.accounts.flatMap((a) => FOLDERS.map((f) => ({ id: `${a.id}:${f.role === "other" ? "projects" : f.role}`, account_id: a.id, name: f.name, role: f.role, unread_count: 0, total_count: 0 })));
  return { accounts, mailboxes, total: spec.accounts.reduce((n, a) => n + a.messages, 0) };
}

/** Batches of message rows (one commit each on the hub). Counters are NOT set here: the ingest keeps them. */
export function* messageBatches(spec: MailSpec, batchSize = 1000): Generator<Row[]> {
  const rand = rng(spec.seed);
  const pick = <T>(a: T[]) => a[Math.floor(rand() * a.length)];
  const word = (() => { const vocab = Array.from({ length: 2500 }, () => Array.from({ length: 2 + Math.floor(rand() * 2) }, () => pick(SYL)).join("")); return () => (rand() < 0.18 ? pick(COMMON) : vocab[Math.floor(Math.pow(rand(), 1.6) * vocab.length)]); })();
  const words = (n: number) => Array.from({ length: n }, word).join(" ");
  const people = Array.from({ length: 300 }, (_, i) => { const f = pick(FIRST), l = pick(LAST); return { name: `${f} ${l}`, addr: `${f}.${l}.${i}@example.test`.toLowerCase() }; });
  let batch: Row[] = [];
  for (const acct of spec.accounts) {
    const uid = new Map<string, number>();
    let made = 0, threadN = 0;
    while (made < acct.messages) {
      // a conversation: 1 to 8 messages within a few days; older conversations are sparser
      const age = Math.pow(rand(), 1.4) * spec.years * 365 * DAY;
      const base = spec.endAt - age;
      const size = Math.min(acct.messages - made, 1 + Math.floor(-Math.log(1 - rand()) * 1.6));
      const subject = words(3 + Math.floor(rand() * 4));
      const who = pick(people);
      const threadId = `${acct.id}:t${++threadN}`;
      const home = rand() < 0.3 ? "inbox" : rand() < 0.65 ? "archive" : rand() < 0.5 ? "trash" : rand() < 0.5 ? "spam" : "projects";
      for (let i = 0; i < size; i++) {
        const mine = i % 2 === 1 && home !== "spam";
        const role = mine ? "sent" : home === "projects" ? "other" : home;
        const box = `${acct.id}:${role === "other" ? "projects" : role}`;
        const n = (uid.get(box) ?? 0) + 1; uid.set(box, n);
        const date = Math.min(spec.endAt, Math.round(base + i * (rand() * 2 * DAY)));
        const fresh = spec.endAt - date;
        const unread = role === "inbox" && rand() < (fresh < DAY ? 0.8 : fresh < 7 * DAY ? 0.4 : 0.04);
        const snippet = words(14 + Math.floor(rand() * 10));
        batch.push({
          id: `${box}:${n}`, account_id: acct.id, mailbox_id: box, role, uid: n, message_id: `<${acct.id}.${threadN}.${i}@example.test>`, thread_id: threadId,
          subject: (i ? "Re: " : "") + subject, sender: mine ? acct.name : who.name, from_addr: mine ? acct.address : who.addr, to_text: mine ? who.addr : acct.address,
          date, snippet, unread, flagged: rand() < 0.02, answered: !mine && i < size - 1, draft: false,
          labels: rand() < 0.2 ? JSON.stringify([pick(LABELS)]) : "[]", size: 2_000 + Math.floor(Math.pow(rand(), 3) * 400_000), has_attachments: rand() < 0.15,
          body_key: `body/${box}:${n}`, snoozed_until: null,
        });
        made++;
        if (batch.length >= batchSize) { yield batch; batch = []; }
      }
    }
  }
  if (batch.length) yield batch;
}

/** The newest message of a folder, a word that occurs in some subject, etc.: handy for scenarios and tests. */
export function firstBatch(spec: MailSpec, n = 1000): Row[] { return messageBatches(spec, n).next().value ?? []; }
