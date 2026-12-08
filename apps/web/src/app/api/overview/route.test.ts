/**
 * Contrato de /api/overview para la auditoría «30 contra 90 días» (8-dic-2026):
 *
 *  - Guarda de periodo anterior: DF se recoge desde el 15-jul. A 90 días el
 *    anterior (12-jun → 9-sep) tenía 57 de 90 días con datos y el tablero
 *    pintaba +349 % de volumen y +75 puntos de riesgo: ahora sale «sin base».
 *    A 30 días (10-oct → 8-nov) la base está entera y el cambio se pinta.
 *  - Base del riesgo: `crisis.baseline` dice contra qué % de negativas se mide,
 *    de qué días y si es la base corta o la larga (0.291 Elevado contra 44.1 %
 *    a 30 días; 0.958 Crisis contra 24.2 % a 90).
 *  - Un anterior en cero ya no pinta «+100 %».
 *
 * Sin DB: se simulan los cargadores de @eco/shared, la agencia y la composición.
 */
import { NextRequest } from 'next/server';

const t = (negative: number, neutral: number, positive: number) => ({ negative, neutral, positive, total: negative + neutral + positive });

let mockCoverageStart: string | null = '2026-07-15';
let mockTotals = { cur: t(900, 500, 101), prev: t(1500, 800, 104) };
let mockCur: Record<string, unknown> = {};
let mockPrev: Record<string, unknown> = {};
/** Inicio de la ventana pedida: distingue la carga de la ventana de la del periodo anterior. */
let mockWindowStart = '';

jest.mock('@eco/shared', () => {
  const actual = jest.requireActual('@eco/shared');
  return {
    ...actual,
    buildSentimentReport: jest.fn(async (_c: unknown, _a: string, startYmd: string, endYmd: string) => ({
      periodStart: startYmd,
      periodEnd: endYmd,
      totals: mockTotals.cur,
      prevTotals: mockTotals.prev,
      deltaVsPrev: { negative: -40, neutral: -37.5, positive: -2.9 },
      dailySeries: [{ date: startYmd, negative: 1, neutral: 1, positive: 1 }, { date: endYmd, negative: 1, neutral: 1, positive: 1 }],
      topicsTable: [],
    })),
    loadMetricsForWindow: jest.fn(async (_c: unknown, _a: string, startYmd: string) => (startYmd === mockWindowStart ? mockCur : mockPrev)),
    loadDailySentimentSeries: jest.fn(async () => []),
    loadHourlySentimentSeries: jest.fn(async () => []),
    loadAgencyCoverage: jest.fn(async () => ({ importFed: false, startYmd: mockCoverageStart, lastPublishedAt: null, lastIngestedAt: null, lastCompleteYmd: null })),
  };
});
jest.mock('@eco/database', () => ({
  getPool: () => ({
    query: async (sql: string) => (/FROM agencies/.test(sql) ? { rows: [{ slug: 'df', name: 'Departamento de la Familia' }] } : { rows: [] }),
  }),
}));
jest.mock('@/lib/agency', () => ({ resolveAgencyId: async () => 'agency-df' }));
jest.mock('@/lib/mentions/universe-config', () => ({ universeOptsForAgencyId: async () => ({}), universeLabel: () => 'sin pertinencia baja' }));
jest.mock('@/lib/log', () => ({ log: { info: () => undefined, warn: () => undefined, error: () => undefined } }));
jest.mock('@/lib/mentions/composition', () => {
  const actual = jest.requireActual('@/lib/mentions/composition');
  return {
    ...actual,
    // La aritmética real, sin las consultas: la guarda llega como último argumento.
    loadComposition: async (_p: unknown, _a: string, _w: unknown, opts: unknown, totals: never, _ag: unknown, prevBase: never) =>
      actual.buildComposition({ comments: 0, total: 0, pct: 0 }, { comments: 0, total: 0, pct: 0 }, totals, opts, undefined, prevBase),
  };
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GET } = require('./route') as typeof import('./route');

const metrics = (crisisRiskScore: number | null, crisisBaseline: unknown) => ({
  nss: -55, nss7d: null, nss30d: null, brandHealthIndex: 0.4, engagementRate: 1.2, totalReach: 1000,
  crisisRiskScore, crisisBaseline, lowSample: false,
});

let ip = 0;
const call = async (from: string, to: string) => {
  mockWindowStart = from;
  const res = await GET(new NextRequest(`http://localhost/api/overview?period=custom&from=${from}&to=${to}&agency=df`, {
    headers: { 'x-forwarded-for': `10.1.0.${++ip}` },
  }));
  expect(res.status).toBe(200);
  return res.json();
};

beforeEach(() => {
  mockCoverageStart = '2026-07-15';
  mockTotals = { cur: t(900, 500, 101), prev: t(1500, 800, 104) };
});

describe('/api/overview — guarda de periodo anterior', () => {
  test('DF a 90 días: anterior 12-jun → 9-sep (57 de 90 días cubiertos) → sin base', async () => {
    mockTotals = { cur: t(4500, 2400, 352), prev: t(600, 900, 115) }; // 7,252 contra 1,615: el «+349 %»
    mockCur = metrics(0.958, { negShare: 0.2423, kind: 'corta', fromYmd: '2026-08-11', toYmd: '2026-09-09', days: 30 });
    mockPrev = metrics(0.207, null);
    const j = await call('2026-09-10', '2026-12-08');

    expect([j.prevPeriodStart, j.prevPeriodEnd]).toEqual(['2026-06-12', '2026-09-09']);
    expect(j.prevBaseline).toEqual({ days: 90, coveredDays: 57, volume: false, sentiment: false });
    expect(j.currentMetrics.totalMentionsDelta).toBeNull();
    expect(j.currentMetrics.totalMentionsDeltaDisplay).toMatchObject({ word: 'sin base', hasBaseline: false, value: null });
    expect(j.deltaVsPrev).toEqual({ negative: null, neutral: null, positive: null });
    expect(j.crisis.prevWindow).toBeNull();
    expect(j.composition.deltas.total).toMatchObject({ pct: null, partialBase: true });
    // La cifra de la ventana no cambia: solo deja de compararse.
    expect(j.crisis.window).toBe(0.958);
    expect(j.currentMetrics.totalMentions).toBe(7252);
  });

  test('DF a 30 días: anterior 10-oct → 8-nov entero dentro de la cobertura → con base', async () => {
    mockCur = metrics(0.291, { negShare: 0.4412, kind: 'larga', fromYmd: '2026-08-11', toYmd: '2026-11-08', days: 90 });
    mockPrev = metrics(0.465, null);
    const j = await call('2026-11-09', '2026-12-08');

    expect([j.prevPeriodStart, j.prevPeriodEnd]).toEqual(['2026-10-10', '2026-11-08']);
    expect(j.prevBaseline).toMatchObject({ days: 30, coveredDays: 30, volume: true, sentiment: true });
    expect(j.currentMetrics.totalMentionsDelta).toBe(-37.6); // 1,501 contra 2,404
    expect(j.currentMetrics.totalMentionsDeltaDisplay).toMatchObject({ hasBaseline: true, direction: 'down', value: '−38%' });
    expect(j.deltaVsPrev).toEqual({ negative: -40, neutral: -37.5, positive: -2.9 });
    expect(j.crisis.prevWindow).toBe(0.465);
    expect(j.composition.deltas.total.partialBase).toBeUndefined();
  });

  test('anterior en cero con base entera: sin «+100 %»', async () => {
    mockTotals = { cur: t(10, 20, 5), prev: t(0, 0, 0) };
    mockCur = metrics(0.1, null);
    mockPrev = metrics(null, null);
    const j = await call('2026-11-09', '2026-12-08');
    expect(j.currentMetrics.totalMentionsDelta).toBeNull();
    expect(j.currentMetrics.totalMentionsDeltaDisplay.value).toBe('nuevo');
  });
});

describe('/api/overview — base del riesgo de crisis', () => {
  test('a 30 días se mide contra la base larga; a 90, contra la corta', async () => {
    mockCur = metrics(0.291, { negShare: 0.4412, kind: 'larga', fromYmd: '2026-08-11', toYmd: '2026-11-08', days: 90 });
    mockPrev = metrics(0.465, null);
    const d30 = await call('2026-11-09', '2026-12-08');
    expect(d30.crisis.baseline).toEqual({ negSharePct: 44.1, kind: 'larga', fromYmd: '2026-08-11', toYmd: '2026-11-08', days: 90 });

    mockCur = metrics(0.958, { negShare: 0.2423, kind: 'corta', fromYmd: '2026-08-11', toYmd: '2026-09-09', days: 30 });
    const d90 = await call('2026-09-10', '2026-12-08');
    expect(d90.crisis.baseline).toEqual({ negSharePct: 24.2, kind: 'corta', fromYmd: '2026-08-11', toYmd: '2026-09-09', days: 30 });
  });

  test('sin riesgo que mostrar (muestra insuficiente) o sin historia: baseline null', async () => {
    mockCur = metrics(null, { negShare: 0.3, kind: 'corta', fromYmd: '2026-10-10', toYmd: '2026-11-08', days: 30 });
    mockPrev = metrics(null, null);
    expect((await call('2026-11-09', '2026-12-08')).crisis.baseline).toBeNull();
    mockCur = metrics(0.2, null);
    expect((await call('2026-11-09', '2026-12-08')).crisis.baseline).toBeNull();
  });
});
