/**
 * Helpers de fecha en zona horaria — usados por el lambda eco-weekly-report
 * y por /api/overview para que ambos calculen exactamente la misma ventana de
 * "últimos N días naturales cerrados terminando ayer en TZ Puerto Rico".
 */

/**
 * Devuelve YYYY-MM-DD del día calendario en la timezone IANA dada.
 * Usa Intl.DateTimeFormat para no depender de offsets manuales (sin DST issues).
 */
export function ymdInTimeZone(utc: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(utc).reduce<Record<string, string>>((acc, p) => {
    if (p.type !== 'literal') acc[p.type] = p.value;
    return acc;
  }, {});
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Suma `days` (puede ser negativo) a un YMD y devuelve el resultado. */
export function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  const yy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/** Devuelve la hora local (0–23) en la timezone IANA dada. */
export function hourInTimeZone(utc: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    hour: '2-digit',
  }).formatToParts(utc);
  const hourPart = parts.find((p) => p.type === 'hour');
  const h = Number(hourPart?.value ?? '-1');
  if (Number.isNaN(h)) return -1;
  return h === 24 ? 0 : h;
}

const DOW_INDEX: Record<string, number> = {
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
};

/**
 * Día de la semana (0=domingo … 6=sábado, convención de JS `getDay`) del
 * instante dado en la timezone IANA dada. Usado por el gate del reporte
 * semanal (se envía solo cuando el día local coincide con
 * `report_configs.weekly_send_dow`, default 5 = viernes).
 */
export function dowInTimeZone(utc: Date, timeZone: string): number {
  const wd = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' })
    .format(utc);
  return DOW_INDEX[wd] ?? -1;
}

/**
 * Quiebre de serie del sentimiento (calibración NLP del 19-abr-2026: DDEC pasó
 * de 54% a 6% de positivas). La referencia larga de «lo usual» no lo cruza, y
 * un periodo anterior que lo cruza no sirve de base para neto, salud ni riesgo.
 * Vive aquí (y no en metrics.ts) para que coverage.ts lo use sin ciclo.
 */
export const SENTIMENT_SERIES_START = '2026-04-20';

export interface ClosedWindow {
  /** Inicio inclusive de la ventana actual (YYYY-MM-DD en TZ). */
  startYmd: string;
  /** Fin inclusive de la ventana actual (YYYY-MM-DD en TZ); típicamente "ayer". */
  endYmd: string;
  /** Inicio inclusive de la ventana anterior, misma duración. */
  prevStartYmd: string;
  /** Fin inclusive de la ventana anterior. */
  prevEndYmd: string;
}

/**
 * Ventana cerrada de `daysBack` días terminando AYER en la TZ dada. La ventana
 * previa tiene la misma duración y termina justo antes de `startYmd`.
 *
 * Para `daysBack=7`, matchea exactamente la lógica del lambda eco-weekly-report
 * (líneas 290–295 de buildReport): el correo se envía 6 AM PR, ayer ya es un
 * día completo, no incluimos hoy parcial.
 */
export function closedWindowYmdInTZ(
  daysBack: number,
  now: Date = new Date(),
  timeZone: string = 'America/Puerto_Rico',
): ClosedWindow {
  const today = ymdInTimeZone(now, timeZone);
  return windowEndingOn(addDaysYmd(today, -1), daysBack);
}

/**
 * Ventana de `daysBack` días que termina HOY (incluido, parcial) en la TZ
 * dada. Es la que usa el dashboard: el día en curso siempre aparece. Los
 * correos y el podcast siguen con `closedWindowYmdInTZ` (solo días cerrados).
 */
export function dashboardWindowYmdInTZ(
  daysBack: number,
  now: Date = new Date(),
  timeZone: string = 'America/Puerto_Rico',
): ClosedWindow {
  return windowEndingOn(ymdInTimeZone(now, timeZone), daysBack);
}

/**
 * Ventana de un chip del dashboard. Todos los presets terminan HOY
 * (`dashboardWindowYmdInTZ`) salvo '1D', que es «Ayer»: el último día
 * CERRADO. #154 lo había movido a hoy parcial y el chip seguía diciendo
 * «Ayer» (DF 29-oct: 19 menciones a media mañana → «datos insuficientes»).
 * El día en curso solo se ve con 'HOY'.
 */
export function dashboardPresetWindowYmdInTZ(
  period: string,
  daysBack: number,
  now: Date = new Date(),
  timeZone: string = 'America/Puerto_Rico',
): ClosedWindow {
  return period === '1D'
    ? closedWindowYmdInTZ(1, now, timeZone)
    : dashboardWindowYmdInTZ(daysBack, now, timeZone);
}

function windowEndingOn(endYmd: string, daysBack: number): ClosedWindow {
  const startYmd = addDaysYmd(endYmd, -(daysBack - 1));
  const prevEndYmd = addDaysYmd(startYmd, -1);
  const prevStartYmd = addDaysYmd(prevEndYmd, -(daysBack - 1));
  return { startYmd, endYmd, prevStartYmd, prevEndYmd };
}

/**
 * Mapa canónico período→días. ÚNICA fuente de verdad: los endpoints no deben
 * declarar copias locales (la auditoría de consistencia 2026-08 encontró 7
 * copias divergentes — p.ej. insights sin `Max` → 400, narrativas sin `7D`).
 * Si el SPA añade un chip nuevo, va aquí y en ECO_PERIOD_DAYS de shell.js.
 */
export const PERIOD_DAYS: Record<string, number> = {
  'HOY': 1,
  '1D': 1,
  '5D': 5,
  '7D': 7,
  '30D': 30,
  '90D': 90,
  '1M': 30,
  '2M': 60,
  '3M': 90,
  '6M': 180,
  '1A': 365,
  'Max': 730,
};

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface ResolvedWindow extends ClosedWindow {
  /** true si la ventana vino de from/to explícitos (rango personalizado). */
  custom: boolean;
  /** Días de la ventana actual, inclusive en ambos extremos. */
  days: number;
}

/**
 * Resuelve la ventana temporal del producto a partir de los query params
 * estándar (`period`, `from`, `to`). Semántica única para TODOS los
 * endpoints:
 *
 *  - `from`/`to` válidos (YYYY-MM-DD, from <= to) ganan sobre `period` y se
 *    interpretan como días calendario AST inclusivos; la ventana previa tiene
 *    la misma duración terminando justo antes de `from`.
 *  - Si no, `period` se traduce a una ventana de N días que termina HOY en la
 *    TZ dada (`dashboardWindowYmdInTZ`), con el día en curso incluido aunque
 *    sea parcial; '1D' («Ayer») es el último día cerrado
 *    (`dashboardPresetWindowYmdInTZ`). Los correos NO usan esta función.
 *  - Devuelve null si no hay ni rango válido ni período conocido: el caller
 *    decide si eso es 400 o un default, pero NUNCA debe degradar en silencio
 *    a otra ventana.
 */
export function resolveWindow(opts: {
  period?: string | null;
  from?: string | null;
  to?: string | null;
  now?: Date;
  timeZone?: string;
}): ResolvedWindow | null {
  const { from, to } = opts;
  if (from && to && YMD_RE.test(from) && YMD_RE.test(to) && from <= to) {
    const days = Math.round(
      (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000,
    ) + 1;
    const prevEndYmd = addDaysYmd(from, -1);
    const prevStartYmd = addDaysYmd(prevEndYmd, -(days - 1));
    return { startYmd: from, endYmd: to, prevStartYmd, prevEndYmd, custom: true, days };
  }
  const days = PERIOD_DAYS[opts.period ?? ''];
  if (!days) return null;
  const w = dashboardPresetWindowYmdInTZ(opts.period!, days, opts.now ?? new Date(), opts.timeZone ?? 'America/Puerto_Rico');
  return { ...w, custom: false, days };
}
