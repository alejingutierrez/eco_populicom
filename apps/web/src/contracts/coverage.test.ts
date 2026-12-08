/**
 * Cobertura de datos (@eco/shared/coverage): inicio continuo y corte del
 * exporte para agencias importadas. Casos del examen de métricas de DF
 * (19-oct-2026): el Diario del 18 contó 271 menciones de 382 porque la
 * ventana incluía días sin cargar.
 */
import { coverageFromRow, reportWindowNow, closedWindowYmdInTZ, prevWindowBaseline, resolveWindow } from '@eco/shared';

const DF_ROW = {
  brandwatch_project_id: null,
  brandwatch_query_ids: [-1001],
  start_ymd: '2026-07-28',
  // Segundo exporte: última mención 19-oct 9:38 a.m. AST.
  last_published_at: '2026-10-19T13:38:57.000Z',
  last_ingested_at: '2026-10-19T13:12:00.000Z',
};

describe('coverageFromRow', () => {
  test('DF: importada, inicio continuo y último día completo = el anterior al corte', () => {
    const c = coverageFromRow(DF_ROW);
    expect(c.importFed).toBe(true);
    expect(c.startYmd).toBe('2026-07-28');
    expect(c.lastCompleteYmd).toBe('2026-10-18');
  });

  test('una agencia de Brandwatch no es importada y no tiene corte', () => {
    const c = coverageFromRow({ ...DF_ROW, brandwatch_project_id: 1998405210, brandwatch_query_ids: [2003921640] });
    expect(c.importFed).toBe(false);
    expect(c.lastCompleteYmd).toBeNull();
  });

  test('archivada (sin proyecto ni query) tampoco es importada', () => {
    expect(coverageFromRow({ ...DF_ROW, brandwatch_query_ids: [] }).importFed).toBe(false);
  });

  test('sin fila → vacía', () => {
    expect(coverageFromRow(null)).toEqual({ importFed: false, startYmd: null, lastPublishedAt: null, lastIngestedAt: null, lastCompleteYmd: null });
  });
});

describe('reportWindowNow', () => {
  const now = new Date('2026-10-20T10:00:00.000Z'); // 20-oct 6:00 a.m. AST, hora del Diario

  test('DF: la ventana del Diario del 20-oct termina el 18 (el 19 solo tiene la mañana)', () => {
    const w = closedWindowYmdInTZ(7, reportWindowNow(coverageFromRow(DF_ROW), now), 'America/Puerto_Rico');
    expect([w.startYmd, w.endYmd]).toEqual(['2026-10-12', '2026-10-18']);
  });

  test('Brandwatch: la ventana sigue terminando ayer', () => {
    const bw = coverageFromRow({ ...DF_ROW, brandwatch_project_id: 1, brandwatch_query_ids: [2003911540] });
    const w = closedWindowYmdInTZ(7, reportWindowNow(bw, now), 'America/Puerto_Rico');
    expect(w.endYmd).toBe('2026-10-19');
  });

  test('un corte en el futuro (reloj adelantado) no mueve la ventana más allá de ahora', () => {
    const future = coverageFromRow({ ...DF_ROW, last_published_at: '2026-10-25T00:00:00.000Z' });
    expect(reportWindowNow(future, now)).toEqual(now);
  });
});

// Auditoría 30 contra 90 días (8-dic-2026). DF se recoge desde el 15-jul: a 90
// días el periodo anterior (12-jun → 9-sep) solo tenía 57 días con datos y el
// tablero pintaba +349 % de volumen, +75 puntos de riesgo y −31.2 de neto.
describe('prevWindowBaseline', () => {
  const DF = { startYmd: '2026-07-15' };

  test('DF a 90 días: el anterior 12-jun → 9-sep no está entero en la cobertura → sin base', () => {
    const b = prevWindowBaseline(DF, '2026-06-12', '2026-09-09');
    expect(b).toEqual({ days: 90, coveredDays: 57, volume: false, sentiment: false });
  });

  test('DF a 30 días: el anterior 10-oct → 8-nov está entero → con base', () => {
    const b = prevWindowBaseline(DF, '2026-10-10', '2026-11-08');
    expect(b).toEqual({ days: 30, coveredDays: 30, volume: true, sentiment: true });
  });

  test('son los periodos anteriores que da resolveWindow el 8-dic', () => {
    const now = new Date('2026-12-08T17:33:00Z');
    const w90 = resolveWindow({ period: '3M', now })!;
    const w30 = resolveWindow({ period: '30D', now })!;
    expect([w90.prevStartYmd, w90.prevEndYmd]).toEqual(['2026-06-12', '2026-09-09']);
    expect([w30.prevStartYmd, w30.prevEndYmd]).toEqual(['2026-10-10', '2026-11-08']);
  });

  test('el anterior empieza justo el primer día de cobertura → con base; un día antes → sin base', () => {
    expect(prevWindowBaseline(DF, '2026-07-15', '2026-07-21').volume).toBe(true);
    expect(prevWindowBaseline(DF, '2026-07-14', '2026-07-20')).toMatchObject({ coveredDays: 6, volume: false });
  });

  test('el anterior entero antes de la cobertura: 0 días cubiertos', () => {
    expect(prevWindowBaseline(DF, '2026-01-01', '2026-06-30')).toMatchObject({ coveredDays: 0, volume: false, sentiment: false });
  });

  test('cubierto pero cruza el quiebre de serie del 20-abr: volumen sí, sentimiento no', () => {
    const ddec = { startYmd: '2025-01-03' };
    expect(prevWindowBaseline(ddec, '2026-04-10', '2026-05-09')).toMatchObject({ volume: true, sentiment: false });
    expect(prevWindowBaseline(ddec, '2026-04-20', '2026-05-19')).toMatchObject({ volume: true, sentiment: true });
  });

  test('agencia sin menciones (sin cobertura): sin base de nada', () => {
    expect(prevWindowBaseline({ startYmd: null }, '2026-10-10', '2026-11-08')).toMatchObject({ volume: false, sentiment: false });
  });
});
