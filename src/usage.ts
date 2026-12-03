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

export type Level = 'ok' | 'warn' | 'bad';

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
  margin = 10,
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
  const level: Level =
    time == null ? 'ok' : used <= time ? 'ok' : used <= time + margin ? 'warn' : 'bad';
  return { ...w, used, time, remain, level };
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
