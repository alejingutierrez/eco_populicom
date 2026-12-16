// Repaso largo de menciones tardías (DAT-07), piezas puras y sin I/O.
//
// Brandwatch añade algunas menciones días después de publicadas, con su fecha
// original. La corrida normal mira 8 h detrás del cursor y el refresh diario
// 48 h: lo que se añade más tarde no entraba nunca. En la comparación del
// 15-dic (30 días) faltaban 131 menciones y todas se habían añadido entre 30 h
// y 17 días después de publicadas; ninguna era recuperable con 48 h, una
// ventana de 14 días recuperaba 120 y una de 21 las 131.
// Ver docs/tecnica/dat-07-comparacion-brandwatch.md.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Tope de la ventana: más allá es un backfill a mano, no un repaso diario. */
export const SWEEP_MAX_DAYS = 31;

// X llega sin texto ni fecha y ECO no lo guarda; es el 41 % del volumen de
// Gobernadora y hasta el 83 % de las páginas de la corrida normal.
export const SWEEP_EXCLUDED_PAGE_TYPES = ['twitter'];

// La cuota se cuenta en peticiones, no en menciones. Sin X, 21 días son ~3.000
// menciones en Gobernadora y ~4.800 en DF: a 2.000 por página, 2–3 peticiones
// por query. La API admite hasta 5.000 (2.023 en una sola el 15-dic).
export const SWEEP_PAGE_SIZE = 2000;

// El refresh diario ya cubre las últimas 48 h; el repaso termina un día antes
// de «ahora» y deja 24 h de solape con él.
const SWEEP_END_OFFSET_MS = DAY;

/** Ventana [ahora − días, ahora − 24 h] en ISO. */
export function sweepWindow(nowMs: number, days: number): { startDate: string; endDate: string } {
  const bounded = Math.min(Math.max(Math.floor(days), 2), SWEEP_MAX_DAYS);
  return {
    startDate: new Date(nowMs - bounded * DAY).toISOString(),
    endDate: new Date(nowMs - SWEEP_END_OFFSET_MS).toISOString(),
  };
}

/**
 * Rota la lista según el día: si el tope de requests corta la corrida, mañana
 * empieza por otra query y ninguna queda siempre fuera.
 */
export function rotateByDay<T>(jobs: T[], nowMs: number): T[] {
  if (jobs.length < 2) return jobs;
  const offset = Math.floor(nowMs / DAY) % jobs.length;
  return [...jobs.slice(offset), ...jobs.slice(0, offset)];
}

/** Las menciones de la página que ECO todavía no tiene. */
export function keepUnknown<T extends { resourceId: string }>(mentions: T[], known: Set<string>): T[] {
  return mentions.filter((m) => Boolean(m.resourceId) && !known.has(m.resourceId));
}
