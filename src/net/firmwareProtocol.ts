/**
 * Parser and builders for the Bluetooth controller firmware (ez_pool_final.ino): 9600 baud through an HM-10, one line
 * per message. Pure functions, no dependencies. Lines the Arduino sends are parsed into FwEvent; commands the app
 * sends are plain strings.
 */

export type FwChem = 'ACID' | 'CL';
export type FwAlertName = 'NO_SETTINGS' | 'PH_SENSOR' | 'CL_SENSOR' | 'TEMP_SENSOR' | 'PH_LOW' | 'CL_HIGH' | 'ACID_LOCKOUT' | 'CL_LOCKOUT';
const ALERTS: FwAlertName[] = ['NO_SETTINGS', 'PH_SENSOR', 'CL_SENSOR', 'TEMP_SENSOR', 'PH_LOW', 'CL_HIGH', 'ACID_LOCKOUT', 'CL_LOCKOUT'];

export interface FwSettings { poolGal: number; clPct: number; acidPct: number; clMin: number; clMax: number; phMin: number; phMax: number }

export type FwEvent =
  | { t: 'ready' }
  | { t: 'data'; cl: number | null; ph: number | null; tempF: number | null } // null = "NA"
  | { t: 'dose'; chem: FwChem; ml: number; sec: number }
  | { t: 'prime'; chem: FwChem; ml: number; sec: number }
  | { t: 'mdose'; chem: FwChem; ml: number; sec: number }
  | { t: 'cfg'; s: FwSettings }
  | { t: 'okset'; s: FwSettings }
  | { t: 'err'; what: string; reason: string }
  | { t: 'alert'; name: FwAlertName; on: boolean }
  | { t: 'okstop' } | { t: 'okstart' } | { t: 'pong' }
  | { t: 'cal'; kind: 'ok' | 'warn' | 'reset' | 'atc'; point?: 7 | 4; mv?: number; detail?: string }
  | { t: 'calcl'; kind: 'ok' | 'reset'; offset?: number }
  | { t: 'unknown'; line: string };

const num = (s: string | undefined): number | null => {
  if (s == null || s === 'NA' || s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const chemOf = (s: string | undefined): FwChem | null => (s === 'ACID' || s === 'CL' ? s : null);

function settings(p: string[]): FwSettings | null {
  if (p.length !== 7) return null;
  const v = p.map(num);
  if (v.some(x => x === null)) return null;
  const [poolGal, clPct, acidPct, clMin, clMax, phMin, phMax] = v as number[];
  return { poolGal, clPct, acidPct, clMin, clMax, phMin, phMax };
}

/** Parse one received line. Bluetooth bytes can be lost, so anything malformed becomes {t:'unknown'} and is ignored. */
export function parseFirmwareLine(raw: string): FwEvent {
  const line = raw.trim();
  const p = line.split(',');
  switch (p[0]) {
    case 'READY': return { t: 'ready' };
    case 'PONG': return { t: 'pong' };
    case 'DATA':
      if (p.length === 4) return { t: 'data', cl: num(p[1]), ph: num(p[2]), tempF: num(p[3]) };
      break;
    case 'DOSE': case 'PRIME': case 'MDOSE': {
      const chem = chemOf(p[1]), ml = num(p[2]), sec = num(p[3]);
      const t = p[0] === 'DOSE' ? 'dose' : p[0] === 'PRIME' ? 'prime' : 'mdose';
      if (p.length === 4 && chem && ml !== null && sec !== null) return { t, chem, ml, sec };
      break;
    }
    case 'CFG': { const s = settings(p.slice(1)); if (s) return { t: 'cfg', s }; break; }
    case 'OK':
      if (p[1] === 'SET') { const s = settings(p.slice(2)); if (s) return { t: 'okset', s }; }
      if (p[1] === 'STOP') return { t: 'okstop' };
      if (p[1] === 'START') return { t: 'okstart' };
      break;
    case 'ERR': if (p.length >= 3) return { t: 'err', what: p[1], reason: p.slice(2).join(',') }; break;
    case 'ALERT': case 'CLEAR':
      if (ALERTS.includes(p[1] as FwAlertName)) return { t: 'alert', name: p[1] as FwAlertName, on: p[0] === 'ALERT' };
      break;
    case 'CAL':
      if (p[1] === 'OK' && (p[2] === '7' || p[2] === '4')) return { t: 'cal', kind: 'ok', point: Number(p[2]) as 7 | 4, mv: num(p[3]) ?? undefined };
      if (p[1] === 'WARN') return { t: 'cal', kind: 'warn', detail: p.slice(2).join(',') };
      if (p[1] === 'RESET') return { t: 'cal', kind: 'reset' };
      if (p[1] === 'ATC') return { t: 'cal', kind: 'atc', detail: p[2] };
      break;
    case 'CALCL': {
      const offset = num(p[2]);
      if (p[1] === 'OK' && p.length === 3 && offset !== null) return { t: 'calcl', kind: 'ok', offset };
      if (p[1] === 'RESET' && p.length === 2) return { t: 'calcl', kind: 'reset' };
      break;
    }
  }
  return { t: 'unknown', line };
}

/** Joins BLE notifications (up to 20 bytes each) into lines. The firmware ends every line with \r\n. */
export class LineBuffer {
  private buf = '';
  push(chunk: string): string[] {
    this.buf += chunk;
    const parts = this.buf.split(/\r?\n|\r/);
    this.buf = parts.pop() ?? '';
    if (this.buf.length > 120) this.buf = ''; // a lost newline; drop the garbage rather than grow forever
    return parts.filter(Boolean);
  }
  clear() { this.buf = ''; }
}

// Commands the app sends. The firmware is case-insensitive and ends a command at a newline.
const f = (n: number, d: number) => n.toFixed(d).replace(/\.?0+$/, '') || '0';
export const cmd = {
  set: (s: FwSettings) => `SET,${f(s.poolGal, 1)},${f(s.clPct, 2)},${f(s.acidPct, 2)},${f(s.clMin, 2)},${f(s.clMax, 2)},${f(s.phMin, 2)},${f(s.phMax, 2)}\n`,
  get: () => 'GET\n',
  ping: () => 'PING\n',
  stop: () => 'STOP\n',
  start: () => 'START\n',
  prime: (chem: FwChem, sec: number) => `PRIME,${chem},${f(sec, 1)}\n`,
  mdose: (chem: FwChem, ml: number) => `MDOSE,${chem},${f(ml, 1)}\n`,
  cal7: () => 'CAL7\n',
  cal4: () => 'CAL4\n',
  phReset: () => 'PHRESET\n',
  atc: (on: boolean) => (on ? 'ATC1\n' : 'ATC0\n'),
  calCl: (ppm: number) => `CALCL,${f(ppm, 2)}\n`,
  clReset: () => 'CLRESET\n',
};
