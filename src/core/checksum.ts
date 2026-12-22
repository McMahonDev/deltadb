/** Order-independent table checksum pieces: canonical JSON per row, two 32-bit FNV-1a hashes summed over rows (from livesync). */
function fnv(s: string, seed: number) { let h = seed >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }
export function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
}
export function rowHash(id: string, row: unknown): [number, number] { const t = `${id}\u0000${canonical(row)}`; return [fnv(t, 0x811c9dc5), fnv(t, 0x01000193)]; }
