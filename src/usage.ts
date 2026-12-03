// Pure display logic: no `vscode` import, so it can be unit-tested with plain Node.

export interface WindowDef {
  key: 'five_hour' | 'seven_day';
  label: string;
  seconds: number;
}

export const WINDOWS: readonly WindowDef[] = [
  { key: 'five_hour', label: '5h', seconds: 5 * 3600 },
  { key: 'seven_day', label: '7d', seconds: 7 * 86400 },
];

/** One window as returned by the usage endpoint. */
export interface UsageWindowData {
  utilization?: number | null;
  resets_at?: string | null;
}

/** Response body of the usage endpoint (only the fields we read). */
export type UsageData = Partial<Record<string, UsageWindowData | null>>;

/** under: usage at or below elapsed time; ok/warn/bad: above it, by how far. */
export type Level = 'under' | 'ok' | 'warn' | 'bad';

/** How far usage may run ahead of elapsed time before the bar turns yellow, then red. */
export interface Thresholds {
  /** Above this, yellow. */
  yellow: number;
  /** Above this, red. */
  red: number;
  /**
   * remaining: thresholds are a % of the time left in the window (default).
   * total: thresholds are points of the whole window.
   */
  base: 'remaining' | 'total';
}

export const DEFAULT_THRESHOLDS: Thresholds = { yellow: 10, red: 25, base: 'remaining' };

/** Level for a given usage and elapsed time (both 0–100). */
export function levelFor(used: number, time: number | null, t: Thresholds): Level {
  if (time == null || used <= time) return 'under';
  const scale = t.base === 'remaining' ? (100 - time) / 100 : 1;
  const ahead = used - time;
  return ahead <= t.yellow * scale ? 'ok' : ahead <= t.red * scale ? 'warn' : 'bad';
}

export interface WindowState extends WindowDef {
  /** Usage of the window, 0–100. */
  used: number;
  /** Elapsed time of the window, 0–100, or null when the reset time is unknown. */
  time: number | null;
  /** Seconds until reset, or null when unknown. */
  remain: number | null;
  level: Level;
}

/** Build the display model for one window. */
export function windowState(
  w: WindowDef,
  data: UsageData | null,
  thresholds: Thresholds = DEFAULT_THRESHOLDS,
  now = Date.now(),
): WindowState | null {
  const d = data?.[w.key];
  if (!d || d.utilization == null) return null;
  const used = Math.max(0, Math.min(100, Number(d.utilization)));
  let time: number | null = null;
  let remain: number | null = null;
  if (d.resets_at) {
    remain = Math.max(0, (Date.parse(d.resets_at) - now) / 1000);
    time = Math.max(0, Math.min(100, (1 - remain / w.seconds) * 100));
  }
  return { ...w, used, time, remain, level: levelFor(used, time, thresholds) };
}

export function fmtRemain(s: number | null): string {
  if (s == null) return '—';
  if (s >= 86400) return `${Math.floor(s / 86400)}d${Math.floor((s % 86400) / 3600)}h`;
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
}

export function textBar(st: Pick<WindowState, 'used' | 'time'>, width = 10): string {
  const fill = Math.round((st.used / 100) * width);
  const mark = st.time == null ? -1 : Math.min(width - 1, Math.floor((st.time / 100) * width));
  let s = '';
  for (let i = 0; i < width; i++) s += i === mark ? '┃' : i < fill ? '█' : '░';
  return s;
}
