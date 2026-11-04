import type { Tone } from './lib/display';

export const colors = {
  bg: '#F3F6F9',
  card: '#FFFFFF',
  text: '#0F1B2A',
  textMuted: '#5A6B7D',
  border: '#DCE3EA',
  primary: '#0A6FB8',
  primaryText: '#FFFFFF',
  band: '#D7ECDF',
  track: '#E6ECF1',
  ok: '#1E7A46',
  okBg: '#E3F3EA',
  warn: '#9A5B00',
  warnBg: '#FFF1DB',
  bad: '#B42318',
  badBg: '#FDE7E5',
  neutral: '#3D4E60',
  neutralBg: '#E9EEF3',
};

export const toneColors: Record<Tone, { fg: string; bg: string }> = {
  ok: { fg: colors.ok, bg: colors.okBg },
  warn: { fg: colors.warn, bg: colors.warnBg },
  bad: { fg: colors.bad, bg: colors.badBg },
  neutral: { fg: colors.neutral, bg: colors.neutralBg },
};

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 };
export const radius = { sm: 6, md: 12, pill: 999 };
export const font = { small: 13, body: 15, title: 17, h2: 20, big: 34 };
