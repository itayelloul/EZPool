/**
 * Test support: a fake HM-10 + Uno that answers like firmware/ez_pool_final/ez_pool_final.ino, for the Bluetooth
 * tests (src/data/bleSource.test.ts, src/screens.test.tsx). Replies come on a resolved promise, so they also arrive
 * under Jest's fake timers. The real sketch has its own tests in firmware/test.
 */
import type { ControllerLink } from './bleController';
import type { LinkState } from './firmwareStore';

/** Answers commands the way the sketch's handleLine() does. */
export function fakeFirmware(opts: { settings?: string | null } = {}) {
  let cfg = opts.settings === undefined ? '10.0,8.25,5.00,1.50,2.50,7.20,7.80' : opts.settings;
  const lines = new Set<(l: string) => void>(), states = new Set<(s: LinkState) => void>();
  const sent: string[] = [];
  let up = false;
  const say = (l: string) => lines.forEach(h => h(l));
  const link: ControllerLink & { sent: string[]; say: typeof say; drop(): void } = {
    sent, say,
    module: { id: 'AA:BB', name: 'HMSoft' },
    isConnected: () => up,
    onLine: h => { lines.add(h); return () => { lines.delete(h); }; },
    onState: h => { states.add(h); return () => { states.delete(h); }; },
    setRemembered: () => {},
    destroy: () => {},
    async connect() { states.forEach(h => h('connecting')); up = true; states.forEach(h => h('connected')); },
    async disconnect() { up = false; states.forEach(h => h('disconnected')); },
    drop() { up = false; states.forEach(h => h('disconnected')); },
    async write(text) {
      sent.push(text);
      const [c, ...args] = text.trim().toUpperCase().split(',');
      void Promise.resolve().then(() => {
        if (c === 'GET') say(cfg ? `CFG,${cfg}` : 'ERR,GET,NO_SETTINGS');
        else if (c === 'SET') {
          if (Number(args[4]) > 10) { say('ERR,SET,CL_RANGE'); return; }
          cfg = args.join(','); say(`OK,SET,${cfg}`);
        } else if (c === 'STOP') say('OK,STOP');
        else if (c === 'START') say('OK,START');
        else if (c === 'PRIME') say(`PRIME,${args[0]},${(Number(args[1]) * 200 / 60).toFixed(1)},${Number(args[1]).toFixed(1)}`);
        else if (c === 'MDOSE') {
          const ml = Number(args[1]);
          if (args[0] === 'CL' && ml > 3) say('ERR,MDOSE,CL_TOO_HIGH');
          else say(`MDOSE,${args[0]},${ml.toFixed(1)},${(ml / 200 * 60).toFixed(1)}`);
        } else if (c === 'CALCL') {
          const offset = Number(args[0]) - 1.5; // the sensor reads 1.5 ppm
          say(Math.abs(offset) > 2 ? 'ERR,CALCL,TOO_FAR' : `CALCL,OK,${offset.toFixed(2)}`);
        } else if (c === 'CLRESET') say('CALCL,RESET');
        else if (c === 'CAL7') { say('CAL,WARN,READING_STILL_MOVING'); say('CAL,OK,7,1503.2'); }
        else if (c === 'CAL4') say('CAL,OK,4,2030.0');
      });
    },
  };
  return link;
}
