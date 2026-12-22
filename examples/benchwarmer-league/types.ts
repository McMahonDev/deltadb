/** Shapes of the JSON columns. Loose on purpose: the real ones live in Benchwarmer's own packages; deltadb only stores them as text. */
export type LeagueSettings = Record<string, unknown>;
export type CardEffect = { kind: string; teamId: string; points?: number; detail?: string };
export type SettingChange = { key: string; from: unknown; to: unknown };
export type LineupSnapshot = { playerId: string; slot: string; points: number }[];
export type CatTotalsRow = { skaters: Record<string, number>; goalies: Record<string, number> };
export type WidgetLayout = { widgets: Array<{ id: string; x: number; y: number; w: number; h: number }> };
export type VisitSnap = { at: number; matchups: Array<{ id: string; mine: number; theirs: number }> };
export type VisitCleared = Record<string, number>;
export type RedZoneTakeovers = { td: boolean; lead: boolean; big: boolean; turnover: boolean };
