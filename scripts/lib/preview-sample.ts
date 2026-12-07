/**
 * Datos de ejemplo que comparten las vistas previas del Diario y del Semanal
 * («Primera plana», dic 2026): la semana del 30 nov al 6 dic 2026 de la
 * Gobernadora. Las cifras son las de esa semana; los textos son ilustrativos
 * y, como pide el diseño, la prosa no lleva conteos de menciones.
 */
import type { OpenIssue, OpenIssuesResult } from '../../packages/shared/src/narratives/open-issues.ts';
import type { SustainedLevel, SustainedWindow } from '../../packages/shared/src/narratives/sustained-level.ts';

export const SAMPLE_AGENCY = {
  agencyName: 'Gobernadora de Puerto Rico',
  agencyShortName: 'GOBERNADORA',
  agencyKicker: 'GOBERNADORA · Gobernadora de Puerto Rico',
  slug: 'gobernadora',
};

export const SAMPLE_PERIOD = '30 nov – 6 dic 2026';
export const SAMPLE_PREV_PERIOD = '23 – 29 nov 2026';

/** Marcador SVG para ver los espacios de imagen (en producción: la foto de la nota o la imagen del post). */
export function mockImage(w: number, h: number, label: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#DCDDDF"/><text x="50%" y="50%" font-family="Helvetica" font-size="${Math.max(12, Math.round(h / 14))}" fill="#5F6368" text-anchor="middle">${label}</text></svg>`,
  )}`;
}

/** Serie diaria de la semana (lunes 30 nov a domingo 6 dic). */
export const SAMPLE_DAILY_SERIES = [
  { date: '2026-11-30', dayLabel: 'lun 30', negative: 9, neutral: 46, positive: 1 },
  { date: '2026-12-01', dayLabel: 'mar 1', negative: 24, neutral: 106, positive: 2 },
  { date: '2026-12-02', dayLabel: 'mié 2', negative: 7, neutral: 71, positive: 3 },
  { date: '2026-12-03', dayLabel: 'jue 3', negative: 6, neutral: 134, positive: 4 },
  { date: '2026-12-04', dayLabel: 'vie 4', negative: 14, neutral: 100, positive: 1 },
  { date: '2026-12-05', dayLabel: 'sáb 5', negative: 4, neutral: 76, positive: 2 },
  { date: '2026-12-06', dayLabel: 'dom 6', negative: 1, neutral: 31, positive: 0 },
];

/** Total de cada día de la semana anterior (23 al 29 nov), en el mismo orden. */
export const SAMPLE_PREV_DAILY_TOTALS = [48, 55, 61, 52, 118, 82, 52];

export const SAMPLE_TOTALS = { negative: 65, neutral: 564, positive: 13, total: 642 };
export const SAMPLE_PREV_TOTALS = { negative: 130, neutral: 310, positive: 28, total: 468 };

function issue(p: Pick<OpenIssue, 'id' | 'name' | 'daysOpen' | 'openSince' | 'reopened' | 'stage' | 'week' | 'prevWeek' | 'negPct' | 'voices'> & { voice: { label: string; sharePct: number }; lead?: string }): OpenIssue {
  const negWeek = Math.round((p.negPct * p.week) / 100);
  return {
    id: p.id,
    name: p.name,
    lead: p.lead ? { id: `${p.id}-lead`, name: p.lead, week: Math.round(p.week * 0.6) } : null,
    narrativeIds: [p.id],
    week: p.week,
    prevWeek: p.prevWeek,
    negWeek,
    posWeek: 0,
    negPct: p.negPct,
    openSince: p.openSince,
    firstEverDay: p.openSince,
    daysOpen: p.daysOpen,
    reopened: p.reopened,
    lastDay: '2026-12-06',
    stage: p.stage,
    voice: { key: p.voice.label.toLowerCase(), label: p.voice.label, basis: 'interactions', value: p.voice.sharePct * 10, total: 1000, sharePct: p.voice.sharePct, mentions: 3, media: true },
    voices: p.voices,
    score: p.week + negWeek,
  };
}

export const SAMPLE_OPEN_ISSUES: OpenIssuesResult = {
  agency: { slug: 'gobernadora', name: 'Gobernadora de Puerto Rico', short: 'la gobernadora', article: 'la' },
  asOf: '2026-12-06',
  windows: { week: { from: '2026-11-30', to: '2026-12-06' }, prevWeek: { from: '2026-11-23', to: '2026-11-29' } },
  issues: [
    issue({ id: 'luma', name: 'González anuncia sustitución de LUMA', daysOpen: 45, openSince: '2026-10-23', reopened: false, stage: 'falling', week: 52, prevWeek: 80, negPct: 2, voices: 35, voice: { label: 'Jugando Pelota Dura', sharePct: 72 } }),
    issue({ id: 'miss', name: 'Jennifer Barreto Miss Universe 2026', daysOpen: 32, openSince: '2026-11-05', reopened: true, stage: 'rising', week: 42, prevWeek: 26, negPct: 2, voices: 29, voice: { label: 'Noticentro (WAPA)', sharePct: 81 } }),
    issue({ id: 'pnp', name: 'Publicaciones fotográficas González Colón PNP', daysOpen: 11, openSince: '2026-11-26', reopened: true, stage: 'rising', week: 31, prevWeek: 1, negPct: 0, voices: 14, voice: { label: 'Jay Fonseca', sharePct: 60 }, lead: 'Rosselló reaparece en convención PNP' }),
  ],
  openCount: 9,
  coverage: { weekTotal: 642, inIssues: 270, pct: 42 },
  thresholds: { minWeek: 5, recentDays: 3, gapDays: 14, max: 3 },
};

function levelWindow(days: 14 | 28, total: number, negPct: number, nss: number, startYmd: string): SustainedWindow {
  const negative = Math.round((negPct * total) / 100);
  const positive = Math.max(0, Math.round(((nss + negPct) * total) / 100));
  return { days, startYmd, endYmd: '2026-12-06', total, negative, neutral: total - negative - positive, positive, enoughBase: true, negPct, nss, overNegPct: negPct >= 30, underNss: nss <= -20 };
}

export const SAMPLE_LEVEL: SustainedLevel = {
  asOf: '2026-12-06',
  thresholds: { negPct: 30, nss: -20, minBase: 30 },
  d14: levelWindow(14, 1110, 18, -14, '2026-11-23'),
  d28: levelWindow(28, 2637, 23, -21, '2026-11-09'),
  sustained: false,
};

/** Tema y punto abierto de cada asunto, en el orden de `SAMPLE_OPEN_ISSUES.issues`. */
export const SAMPLE_ISSUE_TITLES = [
  'Salida de LUMA: comité de transición y costo de anular la extensión del contrato',
  'Miss Universe 2026: recibimiento oficial a Jennifer Barreto',
  'Convención del PNP: asistencia de Rosselló y ausencias de alcaldes',
];

/** Qué pasó en los días con más menciones. */
export const SAMPLE_PEAKS = [
  'Martes 1: alcaldes del PNP confirman que no irán a la convención',
  'Jueves 3: la gobernadora anuncia el comité de transición para relevar a LUMA',
  'Viernes 4: Rosselló asiste a la convención',
];

export const SAMPLE_ATTENTION =
  'Tener a mano la base legal del comité de transición de LUMA y la fecha de pago de la Carrera Magisterial. Son los dos señalamientos de la semana que piden un dato verificable.';

export const SAMPLE_INSIGHTS = {
  negative: [
    'Rivera Schatz dijo que no vale la pena consultar con la gobernadora su propuesta de enmienda constitucional, según NotiCel. Acevedo Vilá coincidió con él el miércoles 2 y dijo que ella actuó «de forma destemplada» al rechazarla, reportó El Vocero.',
    'NotiCel contrastó en fotos, el martes 1, la fiesta de Navidad de empleados públicos con la espera de los maestros por el pago de la Carrera Magisterial.',
  ],
  neutral: ['La gobernadora anunció el viernes 4, junto a Ricardo Rosselló, una estrategia del PNP para impulsar la estadidad en el Congreso, informó El Vocero.'],
  positive: ['Molusco celebró el viernes 4 la firma de la Ley 239-2026, que fija por edad la elegibilidad atlética escolar.'],
};
