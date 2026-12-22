// Prueba del handler de eco-ingestion de punta a punta con TODO simulado: AWS
// (S3/SQS/Secrets Manager), pg, fetch de Brandwatch y el reloj. Nunca llama a
// la API real (consumiría la cuota de producción).

const mockS3Send = jest.fn();
const mockSqsSend = jest.fn();
const mockSmSend = jest.fn();
const mockPgQuery = jest.fn();
const mockPgEnd = jest.fn();

jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: class {
    send = (cmd: unknown) => mockS3Send(cmd);
  },
  PutObjectCommand: class {
    constructor(public input: unknown) {}
  },
}));
jest.mock('@aws-sdk/client-sqs', () => ({
  SQSClient: class {
    send = (cmd: unknown) => mockSqsSend(cmd);
  },
  SendMessageBatchCommand: class {
    constructor(public input: unknown) {}
  },
}));
jest.mock('@aws-sdk/client-secrets-manager', () => ({
  SecretsManagerClient: class {
    send = (cmd: unknown) => mockSmSend(cmd);
  },
  GetSecretValueCommand: class {
    constructor(public input: unknown) {}
  },
}));
jest.mock(
  'pg',
  () => ({
    __esModule: true,
    default: {
      Client: class {
        connect = async () => undefined;
        end = () => mockPgEnd();
        query = (sql: string, params?: unknown[]) => mockPgQuery(sql, params);
      },
    },
  }),
  { virtual: true },
);

import { handler } from '../lambda/ingestion/index';

const NOW = Date.parse('2026-10-28T15:05:00Z');
const MINUTE = 60_000;

interface AgencyFixture {
  slug: string;
  brandwatch_project_id: number;
  brandwatch_query_ids: number[];
}

type FetchStep = { status: number; headers?: Record<string, string>; mentions?: Array<{ resourceId: string; date: string | null }>; total?: number };

let cursorWrites: unknown[][];
let touchWrites: unknown[][];
let fetchCalls: Array<{ queryId: string; at: number; url?: string }>;
let logs: string[];
/** Repaso largo: bw_resource_id que ECO «ya tiene», por agencia. */
let knownIds: Record<string, string[]>;
/** Líneas EMF que el handler escribió por stdout (una por corrida). */
let metricLines: Array<Record<string, unknown>>;

/**
 * `cursors` = last_mention_date por query; `lastRuns` = last_run_at por query
 * (la clave del orden). Como la DB de verdad, un INSERT/UPDATE de cursor sube
 * el `last_run_at` de la query a la hora (simulada) de la escritura, así que
 * `lastRuns` sirve también para encadenar dos corridas.
 */
function setupAgencies(
  agencies: AgencyFixture[],
  cursors: Record<number, string> = {},
  lastRuns: Record<number, string> = {},
  opts: { servedAtFails?: boolean } = {},
) {
  mockPgQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
    if (/FROM mentions m JOIN agencies/.test(sql)) {
      const known = new Set(knownIds[params![0] as string] ?? []);
      return { rows: (params![1] as string[]).filter((id) => known.has(id)).map((id) => ({ bw_resource_id: id })) };
    }
    if (/FROM agencies/.test(sql)) return { rows: agencies };
    if (/FROM ingestion_cursors WHERE query_id = ANY/.test(sql)) {
      if (opts.servedAtFails) throw new Error('connection reset');
      const rows = (params![0] as number[])
        // Una fila de cursor siempre trae last_run_at (NOT NULL): sin lastRuns, la query no tiene fila.
        .filter((q) => lastRuns[q] !== undefined)
        .map((q) => ({
          query_id: String(q), // pg devuelve bigint como string
          last_run_at: new Date(lastRuns[q]),
          last_mention_date: cursors[q] ? new Date(cursors[q]) : null,
        }));
      return { rows };
    }
    if (/FROM ingestion_cursors/.test(sql)) {
      const iso = cursors[params![0] as number];
      return { rows: iso ? [{ last_mention_date: iso }] : [] };
    }
    if (/INSERT INTO ingestion_cursors/.test(sql)) {
      cursorWrites.push(params!);
      lastRuns[params![0] as number] = new Date(Date.now()).toISOString();
      return { rows: [] };
    }
    if (/UPDATE ingestion_cursors SET last_run_at/.test(sql)) {
      touchWrites.push(params!);
      lastRuns[params![0] as number] = new Date(Date.now()).toISOString();
      return { rows: [] };
    }
    throw new Error(`unexpected SQL: ${sql}`);
  });
}

/** `script(queryId, callIndexForThatQuery)` decide la respuesta de cada request. */
function setupFetch(script: (queryId: string, n: number) => FetchStep) {
  const perQuery = new Map<string, number>();
  (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string) => {
    const queryId = new URL(url).searchParams.get('queryId')!;
    const n = perQuery.get(queryId) ?? 0;
    perQuery.set(queryId, n + 1);
    fetchCalls.push({ queryId, at: Date.now(), url });
    const step = script(queryId, n);
    const mentions = step.mentions ?? [];
    const body =
      step.status === 200
        ? JSON.stringify({
            results: mentions,
            resultsTotal: step.total ?? mentions.length,
            resultsPage: 0,
            resultsPageSize: 100,
          })
        : 'error body';
    return new Response(body, { status: step.status, headers: step.headers });
  });
}

// PAGE_SIZE del handler: una página LLENA es la que obliga a pedir la siguiente (`results.length === pageSize`).
const PAGINA = 500;
const mention = (i: number, iso: string | null) => ({ resourceId: `r${i}`, date: iso });
const page = (n: number, iso: string) => Array.from({ length: n }, (_, i) => mention(i, iso));

/** Corre el handler avanzando el reloj falso hasta que termine. */
async function run(event: unknown, context?: { getRemainingTimeInMillis: () => number }) {
  const p = handler(event, context);
  let done = false;
  p.then(
    () => (done = true),
    () => (done = true),
  );
  for (let i = 0; i < 5000 && !done; i++) await jest.advanceTimersByTimeAsync(1000);
  return p;
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  cursorWrites = [];
  touchWrites = [];
  fetchCalls = [];
  knownIds = {};
  logs = [];
  metricLines = [];
  mockS3Send.mockReset().mockResolvedValue({});
  mockSqsSend.mockReset().mockResolvedValue({ Failed: [] });
  mockSmSend.mockReset().mockResolvedValue({
    SecretString: JSON.stringify({ username: 'u', password: 'p', host: 'h', port: 5432, dbname: 'd', token: 'tok' }),
  });
  mockPgQuery.mockReset();
  mockPgEnd.mockReset().mockResolvedValue(undefined);
  const grab = (...a: unknown[]) => void logs.push(a.map(String).join(' '));
  jest.spyOn(console, 'log').mockImplementation(grab);
  jest.spyOn(console, 'warn').mockImplementation(grab);
  jest.spyOn(console, 'error').mockImplementation(grab);
  const realWrite = process.stdout.write.bind(process.stdout);
  jest.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
    if (typeof chunk === 'string' && chunk.startsWith('{"_aws"')) {
      metricLines.push(JSON.parse(chunk));
      return true;
    }
    return (realWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write);
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('eco-ingestion: racha de 429 (incidente 28-oct)', () => {
  const agencies: AgencyFixture[] = [
    { slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: [11, 12, 13] },
    { slug: 'df', brandwatch_project_id: 2, brandwatch_query_ids: [21, -1001] },
  ];

  test('el primer query que agota sus reintentos por 429 aborta el resto de la corrida', async () => {
    setupAgencies(agencies);
    setupFetch(() => ({ status: 429 }));

    const res = await run({}, { getRemainingTimeInMillis: () => 15 * MINUTE });

    // Solo la escalera del primer query: 3 requests (antes: 11 por query × 4 queries).
    expect(fetchCalls.map((c) => c.queryId)).toEqual(['11', '11', '11']);
    expect(Date.now() - NOW).toBeLessThanOrEqual(60_000); // 15 s + 30 s de espera (antes ≈ 22 min)
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('ABORTED por cortacircuitos');
    // Lo que falta se reporta; el queryId negativo (import) ni se lista.
    expect(res.body).toContain('ddecpr:12, ddecpr:13, df:21');
    expect(res.body).not.toContain('-1001');
    expect(cursorWrites).toEqual([]);
  });

  test('un 429 que se recupera dentro de los 3 intentos NO aborta nada', async () => {
    setupAgencies(agencies);
    setupFetch((q, n) => (q === '11' && n === 0 ? { status: 429 } : { status: 200 }));

    const res = await run({});

    expect(res.body).not.toContain('ABORTED');
    expect(fetchCalls.map((c) => c.queryId)).toEqual(['11', '11', '12', '13', '21']);
  });

  test('un 5xx persistente en un query NO abre el cortacircuitos: el resto sigue', async () => {
    setupAgencies(agencies);
    setupFetch((q) => (q === '11' ? { status: 500 } : { status: 200 }));

    const res = await run({});

    expect(res.body).toContain('Query 11: FAILED (continúa el resto)');
    expect(res.body).not.toContain('ABORTED');
    expect(new Set(fetchCalls.map((c) => c.queryId))).toEqual(new Set(['11', '12', '13', '21']));
  });

  test('429 a media paginación: el cursor avanza con lo ya encolado y luego aborta', async () => {
    setupAgencies(agencies, { 11: '2026-10-28T14:00:00.000Z' });
    setupFetch((q, n) => {
      if (q === '11' && n === 0) return { status: 200, mentions: page(PAGINA, '2026-10-28T14:30:00.000+0000'), total: 1250 };
      return { status: 429 };
    });

    const res = await run({});

    // página 0 OK + escalera de 3 intentos en la página 1; nadie más se sondea
    expect(fetchCalls.map((c) => c.queryId)).toEqual(['11', '11', '11', '11']);
    // las 500 menciones de la página 0 se encolaron (en lotes de 10)...
    expect(mockSqsSend).toHaveBeenCalledTimes(PAGINA / 10);
    // ...y el cursor se compromete a su fecha (antes: sin avance → la corrida
    // siguiente repetía la página y un backlog grande nunca avanzaba)
    expect(cursorWrites).toEqual([[11, '2026-10-28T14:30:00.000Z', PAGINA]]);
    expect(res.body).toContain('ABORTED por cortacircuitos');
    expect(res.body).toContain('ddecpr:12, ddecpr:13, df:21');
  });

  test('429 en la primera página: no hay nada que comprometer', async () => {
    setupAgencies(agencies, { 11: '2026-10-28T14:00:00.000Z' });
    setupFetch(() => ({ status: 429 }));

    await run({});

    expect(cursorWrites).toEqual([]);
  });

  test('si el lambda casi no tiene tiempo, no duerme una espera que no cabe', async () => {
    setupAgencies(agencies);
    setupFetch(() => ({ status: 429 }));

    // 70 s restantes − 60 s de margen = 10 s de presupuesto < la espera de 15 s
    const res = await run({}, { getRemainingTimeInMillis: () => 70_000 });

    expect(fetchCalls).toHaveLength(1);
    expect(Date.now() - NOW).toBeLessThan(15_000);
    expect(res.body).toContain('ABORTED por cortacircuitos');
  });
});

describe('eco-ingestion: corrida normal (sin regresiones)', () => {
  test('lee, encola, avanza el cursor a la mención más reciente y registra el summary', async () => {
    setupAgencies([{ slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: [11] }], {
      11: '2026-10-28T14:00:00.000Z',
    });
    setupFetch(() => ({
      status: 200,
      mentions: [mention(1, '2026-10-28T14:10:00.000+0000'), mention(2, null), mention(3, '2026-10-28T14:40:00.000+0000'), mention(4, null)],
    }));

    const res = await run({});

    expect(cursorWrites).toEqual([[11, '2026-10-28T14:40:00.000Z', 4]]);
    expect(res.body).toContain('Query 11: 4 mentions in 1 pages');
    expect(res.body).toMatch(/\[run\] mode=incremental requests=1 elapsed=\d+s/);
  });
});

describe('eco-ingestion: cierre de la base colgado (incidente 15-nov)', () => {
  test('si client.end() no vuelve, la corrida termina igual y publica su línea de métricas', async () => {
    setupAgencies([{ slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: [11] }], {
      11: '2026-10-28T14:00:00.000Z',
    });
    setupFetch(() => ({ status: 200, mentions: [mention(1, '2026-10-28T14:10:00.000+0000')] }));
    mockPgEnd.mockReturnValue(new Promise(() => undefined));

    const res = await run({});

    expect(res.body).toContain('Query 11: 1 mentions in 1 pages');
    expect(logs.join('\n')).toContain('DB-CIERRE-COLGADO');
    expect(metricLines).toHaveLength(1);
    expect(metricLines[0]).toMatchObject({ QueriesSondeadas: 1, QueriesFallidas: 0 });
    // 5 s de espera al cierre, no los 900 s del timeout del lambda.
    expect(Date.now() - NOW).toBeLessThan(10_000);
  });
});

describe('eco-ingestion: lookback de la corrida normal', () => {
  const agency = { slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: [11] };
  const startDateOf = () => {
    const url = String((global as unknown as { fetch: jest.Mock }).fetch.mock.calls[0][0]);
    return new URL(url).searchParams.get('startDate');
  };

  test('re-escanea 8 h hacia atrás del cursor (cada hora de más cuesta páginas de cuota)', async () => {
    setupAgencies([agency], { 11: '2026-10-28T14:00:00.000Z' });
    setupFetch(() => ({ status: 200 }));

    await run({});

    expect(startDateOf()).toBe('2026-10-28T06:00:00.000Z');
  });

  test('sin cursor arranca 24 h atrás del reloj, sin lookback', async () => {
    setupAgencies([agency]);
    setupFetch(() => ({ status: 200 }));

    await run({});

    expect(startDateOf()).toBe(new Date(NOW - 24 * 60 * MINUTE).toISOString());
  });
});

describe('eco-ingestion: tamaño de página', () => {
  // La cuota de Brandwatch se cuenta en peticiones: a 500 por página cada ventana de 8 h cabe
  // en una (a 100, Gobernadora pedía 3 y DF 1–2). El tamaño viaja en la URL de cada request.
  const agency = { slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: [11] };
  const pageSizesPedidos = () =>
    (global as unknown as { fetch: jest.Mock }).fetch.mock.calls.map((c) =>
      new URL(String(c[0])).searchParams.get('pageSize'),
    );

  test.each([
    ['incremental', () => ({})],
    ['refresh diario', () => ({ refreshLastHours: 48 })],
    ['backfill manual', () => ({ backfillStartDate: '2026-10-01T00:00:00.000Z', backfillEndDate: '2026-10-02T00:00:00.000Z' })],
  ])('modo %s: pide 500 menciones por página', async (_modo, evento) => {
    setupAgencies([agency], { 11: '2026-10-28T14:00:00.000Z' });
    setupFetch(() => ({ status: 200, mentions: [mention(1, '2026-10-28T14:10:00.000+0000')] }));

    await run(evento());

    expect(pageSizesPedidos()).toEqual(['500']);
  });

  test('una ventana de 1.200 menciones son 3 páginas (500, 500 y 200), no 12', async () => {
    setupAgencies([agency], { 11: '2026-10-28T14:00:00.000Z' });
    setupFetch((_q, n) => ({
      status: 200,
      total: 1200,
      mentions: Array.from({ length: n < 2 ? PAGINA : 200 }, (_, i) => mention(n * PAGINA + i, '2026-10-28T14:10:00.000+0000')),
    }));

    const res = await run({});

    expect(fetchCalls).toHaveLength(3);
    expect(pageSizesPedidos()).toEqual(['500', '500', '500']);
    expect(res.body).toContain('Query 11: 1200 mentions in 3 pages');
    expect(res.body).toMatch(/\[run\] mode=incremental requests=3 /);
  });

  test('una página de 500 con más resultados detrás sigue paginando; una corta, no', async () => {
    setupAgencies([agency], { 11: '2026-10-28T14:00:00.000Z' });
    setupFetch(() => ({ status: 200, total: 120, mentions: page(120, '2026-10-28T14:10:00.000+0000') }));

    await run({});

    expect(fetchCalls).toHaveLength(1);
  });
});

describe('eco-ingestion: cupo propio de ECO (reparto con BrandIQ)', () => {
  // 14 de las 30 peticiones por 10 min son de ECO: 7 por corrida de 5 min. Lo cuenta ECO,
  // sin depender de la cabecera de cuota.
  const seis = { slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: [11, 12, 13, 14, 15, 16] };
  const cursores = Object.fromEntries(seis.brandwatch_query_ids.map((q) => [q, '2026-10-28T14:00:00.000Z']));
  const llena = (n: number) => Array.from({ length: PAGINA }, (_, i) => mention(n * PAGINA + i, '2026-10-28T14:10:00.000+0000'));

  test('un día normal cabe: 6 queries y una con dos páginas son 7 peticiones, sin cortes', async () => {
    setupAgencies([seis], cursores);
    setupFetch((q, n) =>
      q === '11' && n === 0
        ? { status: 200, total: 700, mentions: llena(0) }
        : { status: 200, mentions: [mention(9000 + n, '2026-10-28T14:12:00.000+0000')] },
    );

    const res = await run({});

    expect(fetchCalls).toHaveLength(7);
    expect(res.body).not.toContain('ABORTED');
    expect(metricLines[0]).toMatchObject({ QueriesSondeadas: 6, QueriesFallidas: 0, CorridaAbortada: 0, Peticiones: 7 });
  });

  test('la octava petición no sale: la query a medias guarda lo encolado y sigue en la corrida siguiente', async () => {
    setupAgencies([seis], cursores);
    // La 16 (la última) trae 1.200 menciones: necesita 3 páginas y solo le caben 2.
    setupFetch((q, n) =>
      q === '16'
        ? { status: 200, total: 1200, mentions: n < 2 ? llena(n) : [mention(5000, '2026-10-28T14:10:00.000+0000')] }
        : { status: 200, mentions: [mention(9000, '2026-10-28T14:12:00.000+0000')] },
    );

    const res = await run({});

    expect(fetchCalls).toHaveLength(7);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('request cap reached (7 requests');
    expect(res.body).toContain('[ddecpr] Query 16: FAILED (cortacircuitos');
    // las dos páginas que sí entraron quedan comprometidas en el cursor de la 16
    expect(cursorWrites.filter((w) => w[0] === 16)).toHaveLength(1);
    expect(logs.join('\n')).toContain('Query 16: cursor avanzado');
    expect(metricLines[0]).toMatchObject({ QueriesSondeadas: 5, QueriesFallidas: 1, CorridaAbortada: 1, Peticiones: 7, Avisos429: 0 });
  });
});

describe('eco-ingestion: queries caídas y el tope de 7 (caída de Brandwatch del 17 al 18-nov)', () => {
  // Brandwatch respondió 502 durante 5 horas. Con 3 intentos por query, dos o tres queries
  // caídas gastaban las 7 peticiones de la corrida y las sanas quedaban sin sondear.
  const seis = { slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: [11, 12, 13, 14, 15, 16] };
  const cursores = Object.fromEntries(seis.brandwatch_query_ids.map((q) => [q, '2026-10-28T14:00:00.000Z']));
  const sana = { status: 200, mentions: [mention(9000, '2026-10-28T14:12:00.000+0000')] };

  test('tres queries con 502 cuestan tres peticiones: las tres sanas se sondean en la misma corrida', async () => {
    setupAgencies([seis], cursores);
    setupFetch((q) => (['11', '12', '13'].includes(q) ? { status: 502 } : sana));

    const res = await run({});

    expect(fetchCalls.map((c) => c.queryId)).toEqual(['11', '12', '13', '14', '15', '16']);
    expect(res.body).not.toContain('ABORTED');
    expect(res.body).not.toContain('request cap reached');
    expect(metricLines[0]).toMatchObject({ QueriesSondeadas: 3, QueriesFallidas: 3, CorridaAbortada: 0, Peticiones: 6 });
    // sin esperas de reintento: la corrida no duerme
    expect(Date.now() - NOW).toBeLessThan(5_000);
  });

  test('caída total: las seis se intentan una vez (6 peticiones, no 18) y la corrida cierra sin abortar', async () => {
    setupAgencies([seis], cursores);
    setupFetch(() => ({ status: 502 }));

    const res = await run({});

    expect(fetchCalls).toHaveLength(6);
    expect(res.body).not.toContain('ABORTED');
    expect(metricLines[0]).toMatchObject({ QueriesSondeadas: 0, QueriesFallidas: 6, CorridaAbortada: 0, Peticiones: 6 });
    expect(cursorWrites).toHaveLength(0);
  });

  test('las caídas van primero en la corrida siguiente y aun así las sanas caben, también con una página extra', async () => {
    const lastRuns = Object.fromEntries(seis.brandwatch_query_ids.map((q) => [q, '2026-10-28T15:00:00Z']));
    setupAgencies([seis], cursores, lastRuns);
    const llena = Array.from({ length: PAGINA }, (_, i) => mention(i, '2026-10-28T14:10:00.000+0000'));
    setupFetch((q, n) => {
      if (['12', '14', '15'].includes(q)) return { status: 502 };
      // en la segunda corrida la 16 trae dos páginas
      if (q === '16' && n === 1) return { status: 200, total: 700, mentions: llena };
      return sana;
    });

    await run({});
    fetchCalls = [];
    metricLines = [];
    jest.setSystemTime(NOW + 5 * MINUTE);
    const res = await run({});

    // las tres caídas (no anotaron last_run_at) abren la corrida
    expect(fetchCalls.slice(0, 3).map((c) => c.queryId)).toEqual(['12', '14', '15']);
    expect(new Set(fetchCalls.map((c) => c.queryId))).toEqual(new Set(['11', '12', '13', '14', '15', '16']));
    expect(fetchCalls).toHaveLength(7);
    expect(res.body).not.toContain('ABORTED');
    expect(metricLines[0]).toMatchObject({ QueriesSondeadas: 3, QueriesFallidas: 3, CorridaAbortada: 0, Peticiones: 7 });
  });

  test('un 429 sí conserva sus reintentos en la corrida incremental', async () => {
    setupAgencies([seis], cursores);
    setupFetch((q, n) => (q === '11' && n === 0 ? { status: 429 } : sana));

    const res = await run({});

    expect(fetchCalls.filter((c) => c.queryId === '11')).toHaveLength(2);
    expect(res.body).not.toContain('ABORTED');
    expect(metricLines[0]).toMatchObject({ QueriesSondeadas: 6, QueriesFallidas: 0, Peticiones: 7, Avisos429: 1 });
  });

  test('el refresh diario conserva los reintentos ante un 502', async () => {
    setupAgencies([{ slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: [11] }], cursores);
    setupFetch((_q, n) => (n === 0 ? { status: 502 } : sana));

    const res = await run({ refreshLastHours: 48 });

    expect(fetchCalls).toHaveLength(2);
    expect(res.body).toContain('Query 11: 1 mentions');
  });
});

describe('eco-ingestion: refresh diario de 07:00Z', () => {
  // El handler muta el evento (traduce refreshLastHours a una ventana): uno nuevo por prueba.
  const refresh = () => ({ refreshLastHours: 48 });

  test('espacia los requests 30 s (antes: ~19 req en 20 s) y no toca los cursores', async () => {
    setupAgencies([{ slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: [11, 12, 13] }]);
    setupFetch(() => ({ status: 200 }));

    const res = await run(refresh());

    expect(fetchCalls.map((c) => c.at - NOW)).toEqual([0, 30_000, 60_000]);
    expect(cursorWrites).toEqual([]);
    expect(res.body).toContain('mode=refresh');
  });

  test('tope de 12 requests: lo que sobra se reporta y la corrida termina limpia', async () => {
    const ids = Array.from({ length: 18 }, (_, i) => 100 + i);
    setupAgencies([{ slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: ids }]);
    setupFetch(() => ({ status: 200 }));

    const res = await run(refresh());

    expect(fetchCalls).toHaveLength(12);
    expect(Date.now() - NOW).toBeLessThan(12 * MINUTE);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('ABORTED por cortacircuitos');
    expect(res.body).toContain('request cap reached (12 requests');
    // 100..111 se sondearon; el 112 topó con el cap (abre el cortacircuitos) y 113..117 se saltan
    expect(res.body).toContain('[ddecpr] Query 112: FAILED (cortacircuitos');
    expect(res.body).toContain('5 queries sin sondear: ddecpr:113, ddecpr:114');
  });

  test('un 429 en el refresh lo abandona igual (reintentos acotados; mañana repite la ventana de 48 h)', async () => {
    setupAgencies([{ slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: [11, 12] }]);
    setupFetch(() => ({ status: 429 }));

    const res = await run(refresh());

    expect(fetchCalls).toHaveLength(3);
    expect(res.body).toContain('ABORTED por cortacircuitos');
  });
});

describe('eco-ingestion: backfill manual', () => {
  test('conserva los reintentos largos: 2 s tras el primer 429, no 15 s', async () => {
    setupAgencies([{ slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: [11] }]);
    setupFetch((_q, n) => (n === 0 ? { status: 429 } : { status: 200 }));

    const res = await run({ backfillStartDate: '2026-10-20T00:00:00Z', backfillEndDate: '2026-10-21T00:00:00Z' });

    expect(fetchCalls.map((c) => c.at - NOW)).toEqual([0, 2_000]);
    expect(res.body).toContain('(backfill)');
    expect(res.body).not.toContain('ABORTED');
    expect(cursorWrites).toEqual([]);
  });

  test('sigue sin tocar el cursor aunque falle a media paginación', async () => {
    setupAgencies([{ slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: [11] }]);
    setupFetch((_q, n) =>
      n === 0 ? { status: 200, mentions: page(PAGINA, '2026-10-20T10:00:00.000+0000'), total: 1250 } : { status: 401 },
    );

    const res = await run({ backfillStartDate: '2026-10-20T00:00:00Z', backfillEndDate: '2026-10-21T00:00:00Z' });

    expect(res.body).toContain('FAILED');
    expect(cursorWrites).toEqual([]);
  });
});

describe('eco-ingestion: orden de las queries (la más desatendida primero)', () => {
  const agencies: AgencyFixture[] = [
    { slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: [11, 12] },
    { slug: 'gobernadora', brandwatch_project_id: 3, brandwatch_query_ids: [31] },
    { slug: 'df', brandwatch_project_id: 2, brandwatch_query_ids: [21, -1001] },
  ];
  const order = () => fetchCalls.map((c) => c.queryId);

  test('recorre todas las agencias de la query que lleva más tiempo sin servirse a la más reciente', async () => {
    setupAgencies(agencies, {}, {
      11: '2026-10-28T15:00:00.000Z',
      12: '2026-10-28T14:40:00.000Z',
      31: '2026-10-28T14:50:00.000Z',
      21: '2026-10-28T14:10:00.000Z',
    });
    setupFetch(() => ({ status: 200 }));

    const res = await run({});

    expect(order()).toEqual(['21', '12', '31', '11']);
    expect(logs.some((l) => l.includes('Query order: df:21, ddecpr:12, gobernadora:31, ddecpr:11'))).toBe(true);
    expect(res.body).not.toContain('ABORTED');
  });

  test('cada query usa el project id de SU agencia aunque se intercalen', async () => {
    setupAgencies(agencies, {}, {
      11: '2026-10-28T15:00:00.000Z',
      12: '2026-10-28T14:40:00.000Z',
      31: '2026-10-28T14:50:00.000Z',
      21: '2026-10-28T14:10:00.000Z',
    });
    setupFetch(() => ({ status: 200 }));

    await run({});

    const urls = (global as unknown as { fetch: jest.Mock }).fetch.mock.calls.map((c) => String(c[0]));
    const projectOf = (queryId: string) =>
      /\/projects\/(\d+)\//.exec(urls.find((u) => new URL(u).searchParams.get('queryId') === queryId)!)![1];
    expect(projectOf('21')).toBe('2'); // df
    expect(projectOf('12')).toBe('1'); // ddecpr
    expect(projectOf('31')).toBe('3'); // gobernadora
  });

  test('sin fila de cursor (nunca servida) va primero; sin datos de nadie se conserva el orden de la tabla', async () => {
    setupAgencies(agencies, {}, { 11: '2026-10-28T15:00:00.000Z', 12: '2026-10-28T14:40:00.000Z' });
    setupFetch(() => ({ status: 200 }));
    await run({});
    // 31 y 21 no tienen cursor: van primero, en el orden de la tabla
    expect(order()).toEqual(['31', '21', '12', '11']);

    fetchCalls = [];
    setupAgencies(agencies);
    setupFetch(() => ({ status: 200 }));
    await run({});
    expect(order()).toEqual(['11', '12', '31', '21']);
  });

  test('tras un aborto por 429, lo que se saltó va antes que lo que ya se sirvió', async () => {
    const lastRuns: Record<number, string> = {
      11: '2026-10-28T14:00:00.000Z',
      12: '2026-10-28T14:01:00.000Z',
      31: '2026-10-28T14:02:00.000Z',
      21: '2026-10-28T14:03:00.000Z',
    };
    // Corrida 1: la 11 sale bien y la 12 agota sus reintentos por 429 (cuota parcial).
    setupAgencies(agencies, {}, lastRuns);
    setupFetch((q) => (q === '12' ? { status: 429 } : { status: 200, mentions: page(2, '2026-10-28T15:00:00.000+0000') }));
    const first = await run({});
    expect(first.body).toContain('ABORTED por cortacircuitos');
    expect(first.body).toContain('gobernadora:31, df:21');
    expect(order().filter((q, i, a) => a.indexOf(q) === i)).toEqual(['11', '12']);

    // Corrida 2 (la cuota volvió): la 11 ya se sirvió → va al final; las saltadas, antes.
    fetchCalls = [];
    setupAgencies(agencies, {}, lastRuns);
    setupFetch(() => ({ status: 200 }));
    const second = await run({});
    expect(order()).toEqual(['12', '31', '21', '11']);
    expect(second.body).not.toContain('ABORTED');
  });

  test('una corrida sin menciones anota last_run_at sin mover el cursor', async () => {
    setupAgencies([{ slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: [11, 12] }]);
    setupFetch((q) => (q === '12' ? { status: 200, mentions: page(1, '2026-10-28T14:30:00.000+0000') } : { status: 200 }));

    await run({});

    expect(cursorWrites).toEqual([[12, '2026-10-28T14:30:00.000Z', 1]]);
    expect(touchWrites).toEqual([[11]]);
  });

  test('un fallo al anotar last_run_at no marca la query como fallida', async () => {
    mockPgQuery.mockImplementation(async (sql: string) => {
      if (/FROM agencies/.test(sql)) return { rows: [{ slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: [11] }] };
      if (/FROM ingestion_cursors/.test(sql)) return { rows: [] };
      throw new Error('db caída');
    });
    setupFetch(() => ({ status: 200 }));

    const res = await run({});

    expect(res.body).toContain('Query 11: 0 mentions in 0 pages');
    expect(res.body).not.toContain('FAILED');
  });

  test('si no se puede leer ingestion_cursors, se conserva el orden de la tabla y la corrida sigue', async () => {
    setupAgencies(agencies, {}, { 31: '2026-10-28T09:00:00.000Z' }, { servedAtFails: true });
    setupFetch(() => ({ status: 200 }));

    const res = await run({});

    expect(order()).toEqual(['11', '12', '31', '21']);
    expect(res.body).not.toContain('FAILED');
    expect(logs.some((l) => l.includes('No se pudo leer ingestion_cursors para ordenar'))).toBe(true);
  });

  test('el refresh también va de la más desatendida, sin anotar nada', async () => {
    setupAgencies(agencies, {}, { 11: '2026-10-28T15:00:00.000Z', 12: '2026-10-28T14:00:00.000Z' });
    setupFetch(() => ({ status: 200 }));

    await run({ refreshLastHours: 48 });

    expect(order()).toEqual(['31', '21', '12', '11']);
    expect(touchWrites).toEqual([]);
    expect(cursorWrites).toEqual([]);
  });

  test('el backfill manual conserva el orden de la tabla y no anota nada', async () => {
    setupAgencies(agencies, {}, { 11: '2026-10-28T15:00:00.000Z', 12: '2026-10-28T14:00:00.000Z' });
    setupFetch(() => ({ status: 200 }));

    await run({ backfillStartDate: '2026-10-20T00:00:00Z', backfillEndDate: '2026-10-21T00:00:00Z' });

    expect(order()).toEqual(['11', '12', '31', '21']);
    expect(touchWrites).toEqual([]);
  });
});

describe('eco-ingestion: ceder con la cuota vista (ING-01)', () => {
  const agencies: AgencyFixture[] = [
    { slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: [11, 12] },
    { slug: 'gobernadora', brandwatch_project_id: 2, brandwatch_query_ids: [21] },
    { slug: 'df', brandwatch_project_id: 3, brandwatch_query_ids: [31] },
  ];
  const lastRuns = {
    11: '2026-10-28T15:00:01Z',
    12: '2026-10-28T15:00:02Z',
    21: '2026-10-28T15:00:03Z',
    31: '2026-10-28T15:00:04Z',
  };

  test('con la cuenta en 24 tras la segunda petición, la tercera no sale y la corrida cierra con resumen', async () => {
    setupAgencies(agencies, {}, { ...lastRuns });
    setupFetch((queryId) => ({
      status: 200,
      mentions: [mention(1, '2026-10-28T14:00:00Z')],
      headers: { 'x-rate-limit-used': queryId === '11' ? '20' : '24' },
    }));

    const res = await run({});

    expect(fetchCalls.map((c) => c.queryId)).toEqual(['11', '12']);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('ABORTED por cortacircuitos');
    expect(res.body).toContain('cuota cedida');
    expect(res.body).toContain('1 queries sin sondear: df:31');
    expect(logs.join('\n')).toContain('CUOTA-USADA max=24 techo=24');
    // sin 429 y sin dormir: cedió, no chocó
    expect(Date.now() - NOW).toBeLessThan(5_000);
    expect(metricLines[0]).toMatchObject({ QueriesSondeadas: 2, QueriesFallidas: 2, CorridaAbortada: 1, Avisos429: 0, CuotaUsadaMax: 24 });
  });

  test('lo que cedió va primero en la corrida siguiente', async () => {
    const runs = { ...lastRuns };
    setupAgencies(agencies, {}, runs);
    setupFetch((queryId) => ({
      status: 200,
      mentions: [mention(1, '2026-10-28T14:00:00Z')],
      headers: { 'x-rate-limit-used': queryId === '12' ? '24' : '10' },
    }));
    await run({});
    expect(fetchCalls.map((c) => c.queryId)).toEqual(['11', '12']);

    fetchCalls = [];
    setupFetch(() => ({ status: 200, mentions: [mention(2, '2026-10-28T14:30:00Z')], headers: { 'x-rate-limit-used': '12' } }));
    await run({});
    expect(fetchCalls.map((c) => c.queryId)).toEqual(['21', '31', '11', '12']);
  });

  test('sin la cabecera todo sigue igual: se sondean las cuatro', async () => {
    setupAgencies(agencies, {}, { ...lastRuns });
    setupFetch(() => ({ status: 200, mentions: [mention(1, '2026-10-28T14:00:00Z')] }));

    const res = await run({});

    expect(fetchCalls).toHaveLength(4);
    expect(res.body).not.toContain('ABORTED');
    expect(logs.join('\n')).not.toContain('CUOTA-USADA');
    expect(metricLines[0]).not.toHaveProperty('CuotaUsadaMax');
  });

  test('el backfill manual no cede aunque la cuenta esté en el techo', async () => {
    setupAgencies(agencies);
    setupFetch(() => ({ status: 200, headers: { 'x-rate-limit-used': '29' } }));

    const res = await run({ backfillStartDate: '2026-10-01T00:00:00Z', backfillEndDate: '2026-10-02T00:00:00Z' });

    expect(fetchCalls).toHaveLength(4);
    expect(res.body).not.toContain('ABORTED');
  });
});

describe('eco-ingestion: señal de salud (línea EMF)', () => {
  const agencies: AgencyFixture[] = [
    { slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: [11, 12] },
    { slug: 'df', brandwatch_project_id: 3, brandwatch_query_ids: [31] },
  ];

  test('corrida normal: una línea con las queries sondeadas, las peticiones y la antigüedad del sondeo más viejo', async () => {
    setupAgencies(agencies, {}, {
      11: '2026-10-28T15:00:00Z', // hace 5 min
      12: '2026-10-28T13:35:00Z', // hace 90 min: la desatendida
      31: '2026-10-28T15:00:00Z',
    });
    setupFetch(() => ({ status: 200, mentions: [mention(1, '2026-10-28T14:00:00Z')] }));

    await run({});

    expect(metricLines).toHaveLength(1);
    const line = metricLines[0] as Record<string, any>;
    expect(line).toMatchObject({
      Modo: 'incremental',
      QueriesSondeadas: 3,
      QueriesFallidas: 0,
      CorridaAbortada: 0,
      Avisos429: 0,
      Peticiones: 3,
      MinutosSinSondeoMax: 90,
    });
    const spec = line._aws.CloudWatchMetrics[0];
    expect(spec.Namespace).toBe('ECO/Ingesta');
    // sin dimensiones (alarmas) y por modo (diagnóstico)
    expect(spec.Dimensions).toEqual([[], ['Modo']]);
    expect(spec.Metrics.map((m: { Name: string }) => m.Name)).toEqual(
      expect.arrayContaining(['QueriesSondeadas', 'QueriesFallidas', 'CorridaAbortada', 'Avisos429', 'Peticiones', 'MinutosSinSondeoMax']),
    );
    expect(line._aws.Timestamp).toBeGreaterThanOrEqual(NOW);
  });

  test('una corrida sin menciones también cuenta como sondeada', async () => {
    setupAgencies(agencies, {}, { 11: '2026-10-28T15:00:00Z', 12: '2026-10-28T15:00:00Z', 31: '2026-10-28T15:00:00Z' });
    setupFetch(() => ({ status: 200 }));

    await run({});

    expect(metricLines[0]).toMatchObject({ QueriesSondeadas: 3, QueriesFallidas: 0 });
  });

  test('racha de 429: cero sondeadas, la corrida abortada y los avisos contados', async () => {
    setupAgencies(agencies, {}, { 11: '2026-10-28T15:00:00Z', 12: '2026-10-28T15:00:00Z', 31: '2026-10-28T15:00:00Z' });
    setupFetch(() => ({ status: 429 }));

    const res = await run({});

    expect(res.statusCode).toBe(200); // el lambda no falla: por eso hace falta la métrica
    expect(metricLines[0]).toMatchObject({
      QueriesSondeadas: 0,
      QueriesFallidas: 3,
      CorridaAbortada: 1,
      Avisos429: 3,
      Peticiones: 3,
    });
  });

  test('un 5xx persistente en una query: esa cuenta como fallida y el resto como sondeadas', async () => {
    setupAgencies(agencies, {}, { 11: '2026-10-28T15:00:00Z', 12: '2026-10-28T15:00:00Z', 31: '2026-10-28T15:00:00Z' });
    setupFetch((queryId) => (queryId === '12' ? { status: 500 } : { status: 200 }));

    await run({});

    expect(metricLines[0]).toMatchObject({ QueriesSondeadas: 2, QueriesFallidas: 1, CorridaAbortada: 0 });
  });

  test('si no se puede leer ingestion_cursors, la línea sale sin la antigüedad (no un cero)', async () => {
    setupAgencies(agencies, {}, {}, { servedAtFails: true });
    setupFetch(() => ({ status: 200 }));

    await run({});

    expect(metricLines[0]).toMatchObject({ QueriesSondeadas: 3 });
    expect(metricLines[0]).not.toHaveProperty('MinutosSinSondeoMax');
  });

  test('el refresh y el backfill también publican su línea, con su modo', async () => {
    setupAgencies(agencies, {}, { 11: '2026-10-28T15:00:00Z', 12: '2026-10-28T15:00:00Z', 31: '2026-10-28T15:00:00Z' });
    setupFetch(() => ({ status: 200 }));

    await run({ refreshLastHours: 48 });
    await run({ backfillStartDate: '2026-10-01T00:00:00Z', backfillEndDate: '2026-10-02T00:00:00Z' });

    expect(metricLines.map((l) => l.Modo)).toEqual(['refresh', 'backfill']);
    expect(metricLines[0]).toMatchObject({ QueriesSondeadas: 3 });
    // el backfill no lee cursores: sin antigüedad
    expect(metricLines[1]).not.toHaveProperty('MinutosSinSondeoMax');
  });
});

describe('eco-ingestion: repaso largo de menciones tardías (DAT-07)', () => {
  // El handler muta el evento (traduce sweepLastDays a una ventana): uno nuevo por prueba.
  const sweep = () => ({ sweepLastDays: 21 });
  const agencies: AgencyFixture[] = [{ slug: 'gobernadora', brandwatch_project_id: 1, brandwatch_query_ids: [11] }];
  const sent = () =>
    mockSqsSend.mock.calls.flatMap(
      (c) => (c[0] as { input: { Entries: Array<{ MessageBody: string }> } }).input.Entries.map((e) => JSON.parse(e.MessageBody).resourceId),
    );

  test('pide 21 días sin X en páginas grandes y termina un día antes de ahora', async () => {
    setupAgencies(agencies);
    setupFetch(() => ({ status: 200 }));

    const res = await run(sweep());

    const params = new URL(fetchCalls[0].url!).searchParams;
    expect(params.get('startDate')).toBe(new Date(NOW - 21 * 24 * 60 * MINUTE).toISOString());
    expect(params.get('endDate')).toBe(new Date(NOW - 24 * 60 * MINUTE).toISOString());
    expect(params.getAll('xpageType')).toEqual(['twitter']);
    expect(params.get('pageSize')).toBe('2000');
    expect(res.body).toContain('mode=sweep');
  });

  test('encola y guarda solo lo que ECO no tiene, y no toca los cursores', async () => {
    setupAgencies(agencies, { 11: '2026-10-28T14:00:00.000Z' });
    knownIds = { gobernadora: ['r0', 'r1', 'r3'] };
    setupFetch(() => ({ status: 200, mentions: page(5, '2026-10-15T12:00:00.000+0000') }));

    const res = await run(sweep());

    expect(sent()).toEqual(['r2', 'r4']);
    expect(mockS3Send).toHaveBeenCalledTimes(1);
    const stored = (mockS3Send.mock.calls[0][0] as { input: { Key: string; Body: string } }).input;
    expect(stored.Key).toContain('/sweep-page-0.json');
    expect(JSON.parse(stored.Body).results.map((m: { resourceId: string }) => m.resourceId)).toEqual(['r2', 'r4']);
    expect(res.body).toContain('REPASO 5 revisadas en 1 páginas, 2 recuperadas');
    expect(cursorWrites).toEqual([]);
    expect(touchWrites).toEqual([]);
  });

  test('si ECO ya tiene todo, no encola ni escribe nada', async () => {
    setupAgencies(agencies);
    knownIds = { gobernadora: ['r0', 'r1', 'r2'] };
    setupFetch(() => ({ status: 200, mentions: page(3, '2026-10-15T12:00:00.000+0000') }));

    const res = await run(sweep());

    expect(mockSqsSend).not.toHaveBeenCalled();
    expect(mockS3Send).not.toHaveBeenCalled();
    expect(res.body).toContain('REPASO 3 revisadas en 1 páginas, 0 recuperadas');
  });

  test('lo que otra agencia ya tiene sigue faltando en esta', async () => {
    setupAgencies(agencies);
    knownIds = { ddecpr: ['r0', 'r1'] };
    setupFetch(() => ({ status: 200, mentions: page(2, '2026-10-15T12:00:00.000+0000') }));

    await run(sweep());

    expect(sent()).toEqual(['r0', 'r1']);
  });

  test('espacia los requests 30 s como el refresh', async () => {
    setupAgencies([{ slug: 'ddecpr', brandwatch_project_id: 1, brandwatch_query_ids: [11, 12, 13] }]);
    setupFetch(() => ({ status: 200 }));

    await run(sweep());

    expect(fetchCalls.map((c) => c.at - NOW)).toEqual([0, 30_000, 60_000]);
  });
});
