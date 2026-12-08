/**
 * Reparto de la muestra del texto en el TIEMPO.
 *
 * `loadSamples` tomaba las 20 menciones de más interacción de toda la ventana.
 * A 90 días eso deja fuera el presente (8-dic-2026, de las 20 de la muestra,
 * en los últimos 30 días caían: DF 0, DDECPR 4, Gobernadora 11): el texto de
 * 90 días de DF hablaba de septiembre y octubre (22-sep → 20-oct) y por eso no
 * se parecía al de 30. Cuando la ventana pasa de 31 días se parte en tercios y
 * se toman las de más interacción de CADA uno.
 *
 * Todo puro: las consultas viven en aggregates.ts.
 */

/** Ventanas de hasta estos días se muestrean enteras, como siempre. */
export const SPREAD_MAX_SINGLE_DAYS = 31;

export interface SampleSlice {
  startYmd: string;
  endYmd: string;
  /** Cuántas muestras le tocan a este tramo. */
  quota: number;
}

const DAY_MS = 86_400_000;
const toMs = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`);
const toYmd = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Tramos en que se muestrea `[startYmd, endYmd]` (días inclusivos, del más
 * antiguo al más reciente). Hasta 31 días, uno solo con toda la cuota; más,
 * tres tercios contiguos. Los días y las muestras que sobran al dividir van a
 * los tramos más recientes (90 días y 20 muestras: 30/30/30 días y 6/7/7).
 */
export function sampleSlices(startYmd: string, endYmd: string, total = 20): SampleSlice[] {
  const days = Math.round((toMs(endYmd) - toMs(startYmd)) / DAY_MS) + 1;
  if (!(days > SPREAD_MAX_SINGLE_DAYS)) return [{ startYmd, endYmd, quota: total }];
  const parts = 3;
  const out: SampleSlice[] = [];
  let cursor = toMs(startYmd);
  for (let k = 0; k < parts; k += 1) {
    // El resto se reparte de atrás hacia delante: los últimos tramos reciben uno más.
    const len = Math.floor(days / parts) + (k >= parts - (days % parts) ? 1 : 0);
    const quota = Math.floor(total / parts) + (k >= parts - (total % parts) ? 1 : 0);
    out.push({ startYmd: toYmd(cursor), endYmd: toYmd(cursor + (len - 1) * DAY_MS), quota });
    cursor += len * DAY_MS;
  }
  return out;
}

/**
 * De las candidatas de cada tramo (cada lista ya ordenada de más a menos
 * interacción) toma la cuota del tramo; si un tramo no llena la suya —un mes
 * tranquilo—, el hueco se completa con las mejores sobrantes de los demás. El
 * resultado va de más a menos interacción y, a igualdad, de más a menos
 * reciente: el mismo orden que tenía la muestra sin repartir.
 */
export function pickSpread<T>(
  perSlice: T[][],
  quotas: number[],
  total: number,
  engagement: (x: T) => number,
  publishedMs: (x: T) => number,
): T[] {
  const order = (a: T, b: T) => engagement(b) - engagement(a) || publishedMs(b) - publishedMs(a);
  const picked: T[] = [];
  const rest: T[] = [];
  perSlice.forEach((rows, k) => {
    const q = Math.max(0, quotas[k] ?? 0);
    picked.push(...rows.slice(0, q));
    rest.push(...rows.slice(q));
  });
  if (picked.length < total) picked.push(...rest.sort(order).slice(0, total - picked.length));
  return picked.sort(order).slice(0, total);
}
