/**
 * eco-ai-tasks — arreglos 2, 3 y 5 de la auditoría «30 contra 90 días»
 * (8-dic-2026). Cliente espía y funciones puras: sin DB ni Bedrock.
 *
 *  2. Universo y día de Puerto Rico en todo lo que lee el modelo. Las cuatro
 *     consultas de fuentes, autores, municipios y emociones cortaban el día en
 *     UTC y contaban la pertinencia baja: DF +19.8 % a 30 días y +16.3 % a 90
 *     sobre el total del mismo prompt; DDECPR +77 %.
 *  3. La muestra se reparte en tercios cuando la ventana pasa de 31 días: a 90
 *     días las 20 de DF caían entre el 22-sep y el 20-oct, ninguna en el último mes.
 *  5. El texto se corta en fin de oración: 257 de 363 resúmenes guardados
 *     quedaban a media frase por un `.slice(0, 1400)`.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { clearCoverageCache, buildPeriodSummaryPrompt, buildSentimentInsightsPrompt, buildCachedMetricInsightPrompt, type WeeklyAggregates } from '@eco/shared';
import { buildPeriodAggregates, loadMetricInsightContext, loadSamples, SAMPLES_PER_SENTIMENT } from '../lambda/ai-tasks/aggregates';
import { pickSpread, sampleSlices } from '../lambda/ai-tasks/sample-spread';
import { clipAtSentence, visibleLength, TEXT_MAX_VISIBLE } from '../lambda/ai-tasks/clip';
import { periodComposerInput } from '../lambda/ai-tasks/composer-surfaces';

interface Q { sql: string; params: unknown[] }
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const AGENCY = { id: 'a0000000-0000-0000-0000-000000000001', slug: 'df', name: 'Departamento de la Familia' };

/** Cliente espía: registra el SQL y responde lo mínimo. `rowsFor` da filas a las consultas de muestra. */
function spy(opts: { coverageStart?: string | null; rowsFor?: (q: Q) => unknown[] } = {}) {
  const log: Q[] = [];
  return {
    log,
    async query(sql: string, params: unknown[] = []) {
      const q = { sql: norm(sql), params };
      log.push(q);
      if (/brandwatch_query_ids/.test(sql)) {
        return { rows: [{ brandwatch_project_id: 1, brandwatch_query_ids: [2004156405], start_ymd: opts.coverageStart ?? '2026-07-15', last_published_at: null, last_ingested_at: null }] };
      }
      if (opts.rowsFor) { const rows = opts.rowsFor(q); if (rows.length) return { rows }; }
      if (/COUNT\(/i.test(sql) && !/GROUP BY/i.test(sql)) return { rows: [new Proxy({}, { get: (_t, k) => (typeof k === 'string' ? 0 : undefined) })] };
      return { rows: [] };
    },
  };
}

const mentionQueries = (log: Q[]) => log.filter((q) => /\bmentions\b/.test(q.sql) && !/brandwatch_query_ids/.test(q.sql));
const LEGACY_UNIVERSE = /is_duplicate = false AND \(\S*nlp_pertinence IS NULL OR \S*nlp_pertinence <> 'baja'\)/;
const STRICT_UNIVERSE = /is_duplicate = false AND \S*nlp_pertinence IN \('alta','media'\)/;
const PR_DAY = /AT TIME ZONE 'America\/Puerto_Rico'/;
const UTC_CUT = /published_at\s*>=\s*\(\$\d::date\)|\+ INTERVAL '1 day'/;

beforeEach(() => clearCoverageCache());

describe('arreglo 2 — universo y día de Puerto Rico en lo que lee el modelo', () => {
  test('buildPeriodAggregates: toda consulta a mentions lleva el universo y bordes de PR', async () => {
    const c = spy();
    await buildPeriodAggregates(c, AGENCY, '2026-09-10', '2026-12-08', '2026-06-12', '2026-09-09');
    const qs = mentionQueries(c.log);
    expect(qs.length).toBeGreaterThanOrEqual(8); // el reporte de sentimiento + municipios, autores, fuentes y emociones
    for (const q of qs) {
      expect({ sql: q.sql.slice(0, 90), universo: LEGACY_UNIVERSE.test(q.sql) }).toEqual({ sql: q.sql.slice(0, 90), universo: true });
      expect({ sql: q.sql.slice(0, 90), diaPR: PR_DAY.test(q.sql) }).toEqual({ sql: q.sql.slice(0, 90), diaPR: true });
      expect({ sql: q.sql.slice(0, 90), corteUTC: UTC_CUT.test(q.sql) }).toEqual({ sql: q.sql.slice(0, 90), corteUTC: false });
    }
    // La subconsulta del sentimiento dominante del autor filtra igual que la de fuera.
    const authors = qs.find((q) => /dominant_sentiment/.test(q.sql))!;
    expect(authors.sql.match(/nlp_pertinence IS NULL/g)).toHaveLength(2);
  });

  test('buildPeriodAggregates: con universo estricto ninguna consulta conserva el histórico', async () => {
    const c = spy();
    await buildPeriodAggregates(c, AGENCY, '2026-11-09', '2026-12-08', '2026-10-10', '2026-11-08', { strictUniverse: true });
    for (const q of mentionQueries(c.log)) {
      expect({ sql: q.sql.slice(0, 90), estricto: STRICT_UNIVERSE.test(q.sql), historico: LEGACY_UNIVERSE.test(q.sql) })
        .toEqual({ sql: q.sql.slice(0, 90), estricto: true, historico: false });
    }
  });

  test('loadMetricInsightContext: tópicos, autores, municipios y los dos totales, en el universo y en días de PR', async () => {
    const c = spy();
    await loadMetricInsightContext(c, AGENCY, '2026-11-09', '2026-12-08');
    const qs = mentionQueries(c.log);
    expect(qs).toHaveLength(5);
    for (const q of qs) {
      expect(LEGACY_UNIVERSE.test(q.sql)).toBe(true);
      expect(PR_DAY.test(q.sql)).toBe(true);
      expect(UTC_CUT.test(q.sql)).toBe(false);
    }
  });

  test('loadSamples: universo estricto y días de PR', async () => {
    const c = spy();
    await loadSamples(c, AGENCY.id, '2026-11-09', '2026-12-08');
    const qs = mentionQueries(c.log);
    expect(qs).toHaveLength(3); // 30 días: una consulta por sentimiento, como siempre
    for (const q of qs) {
      expect(STRICT_UNIVERSE.test(q.sql)).toBe(true);
      expect(PR_DAY.test(q.sql)).toBe(true);
      expect(UTC_CUT.test(q.sql)).toBe(false);
      expect(q.params.slice(1, 3)).toEqual(['2026-11-09', '2026-12-08']);
    }
  });

  test('ninguna consulta de agregados o muestras de aggregates.ts vuelve al corte en UTC', () => {
    const src = fs.readFileSync(path.join(__dirname, '../lambda/ai-tasks/aggregates.ts'), 'utf8');
    const fn = (name: string) => {
      const from = src.indexOf(`export async function ${name}(`);
      const next = src.indexOf('\nexport ', from + 10);
      return src.slice(from, next === -1 ? undefined : next);
    };
    for (const name of ['buildPeriodAggregates', 'loadSamples', 'loadMetricInsightContext']) {
      expect({ name, utc: /\+ INTERVAL '1 day'/.test(fn(name)) }).toEqual({ name, utc: false });
      expect({ name, aMano: /is_duplicate = false/.test(fn(name)) }).toEqual({ name, aMano: false });
    }
  });
});

describe('guarda de periodo anterior en el lambda (arreglo 1)', () => {
  const totalRows = (cur: number, prev: number) => (q: Q) =>
    /^SELECT COUNT\(\*\)::int AS total FROM mentions/.test(q.sql) ? [{ total: q.params[1] === '2026-09-10' || q.params[1] === '2026-11-09' ? cur : prev }] : [];

  test('DF a 90 días: anterior 12-jun → 9-sep fuera de la cobertura → sin variación', async () => {
    const ctx = await loadMetricInsightContext(spy({ rowsFor: totalRows(7252, 1615) }), AGENCY, '2026-09-10', '2026-12-08');
    expect(ctx.totalMentions).toBe(7252);
    expect(ctx.totalMentionsDelta).toBeNull(); // antes: +349 %
  });

  test('DF a 30 días: anterior 10-oct → 8-nov dentro de la cobertura → con variación', async () => {
    const ctx = await loadMetricInsightContext(spy({ rowsFor: totalRows(1501, 2404) }), AGENCY, '2026-11-09', '2026-12-08');
    expect(Math.round(ctx.totalMentionsDelta! * 10) / 10).toBe(-37.6);
  });

  test('anterior en cero: null, no «+100 %»', async () => {
    const ctx = await loadMetricInsightContext(spy({ rowsFor: totalRows(40, 0) }), AGENCY, '2026-11-09', '2026-12-08');
    expect(ctx.totalMentionsDelta).toBeNull();
  });

  const AGG: WeeklyAggregates = {
    periodStart: '2026-09-10', periodEnd: '2026-12-08', agencyName: AGENCY.name, agencyShortName: 'DF',
    totals: { negative: 4500, neutral: 2400, positive: 352, total: 7252 },
    deltaVsPrevWeek: { negative: 650, neutral: 166.7, positive: 206.1 },
    dailySeries: [{ date: '2026-09-10', negative: 1, neutral: 1, positive: 1 }],
    byTopic: [], byMunicipality: [], topAuthors: [], topSources: [], topEmotions: [],
  };
  const NO_SAMPLES = { negative: [], neutral: [], positive: [] };

  test('los prompts del periodo no imprimen la variación cuando no hay base', () => {
    const withBase = buildPeriodSummaryPrompt(AGG, NO_SAMPLES);
    expect(withBase).toContain('+650% vs ventana previa');
    for (const prompt of [
      buildPeriodSummaryPrompt({ ...AGG, noPrevBaseline: true }, NO_SAMPLES),
      buildSentimentInsightsPrompt({ ...AGG, noPrevBaseline: true }, NO_SAMPLES),
    ]) {
      expect(prompt).not.toContain('650');
      expect(prompt).not.toContain('206');
      expect(prompt).toContain('sin periodo anterior comparable');
    }
    expect(buildPeriodSummaryPrompt({ ...AGG, noPrevBaseline: true }, NO_SAMPLES)).toContain('NO compares con la ventana previa');
  });

  test('el prompt del insight de métrica tampoco', () => {
    const base = {
      metric: 'volume' as const, agencyName: AGENCY.name, agencyShortName: 'DF', periodStart: '2026-09-10', periodEnd: '2026-12-08',
      value: 7252, subcomponents: {}, topTopics: [], topAuthors: [], topMunicipalities: [], totalMentions: 7252,
    };
    expect(buildCachedMetricInsightPrompt({ ...base, totalMentionsDelta: 349 })).toContain('(+349% vs ventana previa de igual duración)');
    const none = buildCachedMetricInsightPrompt({ ...base, totalMentionsDelta: null });
    expect(none).not.toContain('349');
    expect(none).toContain('(sin periodo anterior comparable)');
  });

  test('el motor no recibe periodo anterior: ni totales ni una variación de la que reconstruirlos', () => {
    const opts = {
      agencyId: AGENCY.id, agencyName: AGENCY.name, shortName: 'DF', prevStartYmd: '2026-06-12', prevEndYmd: '2026-09-09',
      prevTotals: { negative: 600, neutral: 900, positive: 115, total: 1615 },
      commentShare: { comments: 10, total: 100 }, prevCommentShare: { comments: 5, total: 50 },
    };
    const guarded = periodComposerInput({ ...AGG, noPrevBaseline: true }, opts, [] as never);
    expect(guarded.prevTotals).toBeNull();
    expect(guarded.deltaVsPrev).toBeNull();
    expect(guarded.composition).toEqual({ week: opts.commentShare, prevWeek: null });
    const normal = periodComposerInput(AGG, opts, [] as never);
    expect(normal.prevTotals).toEqual(opts.prevTotals);
    expect(normal.deltaVsPrev).toEqual(AGG.deltaVsPrevWeek);
  });
});

describe('arreglo 3 — la muestra se reparte en el tiempo', () => {
  test('hasta 31 días: un solo tramo con toda la cuota', () => {
    expect(sampleSlices('2026-11-09', '2026-12-08')).toEqual([{ startYmd: '2026-11-09', endYmd: '2026-12-08', quota: 20 }]);
    expect(sampleSlices('2026-11-08', '2026-12-08')).toHaveLength(1); // 31 días
    expect(sampleSlices('2026-12-08', '2026-12-08')).toHaveLength(1);
  });

  test('90 días: tres tercios contiguos de 30, cuotas 6/7/7 (el resto va a lo reciente)', () => {
    expect(sampleSlices('2026-09-10', '2026-12-08')).toEqual([
      { startYmd: '2026-09-10', endYmd: '2026-10-09', quota: 6 },
      { startYmd: '2026-10-10', endYmd: '2026-11-08', quota: 7 },
      { startYmd: '2026-11-09', endYmd: '2026-12-08', quota: 7 },
    ]);
  });

  test('32 días (10/11/11) y un año: cubren la ventana sin huecos ni solapes', () => {
    for (const [a, b] of [['2026-11-07', '2026-12-08'], ['2025-12-09', '2026-12-08']]) {
      const s = sampleSlices(a, b);
      expect(s).toHaveLength(3);
      expect([s[0].startYmd, s[2].endYmd]).toEqual([a, b]);
      for (let k = 1; k < 3; k += 1) {
        expect(Date.parse(s[k].startYmd) - Date.parse(s[k - 1].endYmd)).toBe(86_400_000);
      }
      expect(s.reduce((n, x) => n + x.quota, 0)).toBe(20);
    }
    expect(sampleSlices('2026-11-07', '2026-12-08').map((s) => s.endYmd)).toEqual(['2026-11-16', '2026-11-27', '2026-12-08']);
  });

  type R = { id: string; e: number; t: number };
  const rows = (prefix: string, n: number, base: number, t: number): R[] => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, e: base - i, t }));
  const pick = (per: R[][], quotas = [6, 7, 7]) => pickSpread(per, quotas, 20, (r) => r.e, (r) => r.t);

  test('DF a 90 días: aunque lo más comentado sea de septiembre, entran 7 del último mes', () => {
    // Tercio antiguo con muchísima más interacción (la crisis), el reciente con poca.
    const out = pick([rows('sep', 20, 9000, 1), rows('oct', 20, 5000, 2), rows('nov', 20, 100, 3)]);
    expect(out).toHaveLength(20);
    const count = (p: string) => out.filter((r) => r.id.startsWith(p)).length;
    expect([count('sep'), count('oct'), count('nov')]).toEqual([6, 7, 7]); // sin repartir: 20, 0, 0
    // De más a menos interacción, como la muestra de siempre.
    expect(out.map((r) => r.e)).toEqual([...out.map((r) => r.e)].sort((a, b) => b - a));
  });

  test('un tercio tranquilo no achica la muestra: los demás completan con sus mejores sobrantes', () => {
    const out = pick([rows('sep', 20, 9000, 1), rows('oct', 2, 5000, 2), rows('nov', 20, 100, 3)]);
    const count = (p: string) => out.filter((r) => r.id.startsWith(p)).length;
    expect(out).toHaveLength(20);
    expect([count('sep'), count('oct'), count('nov')]).toEqual([11, 2, 7]);
  });

  test('menos menciones que la cuota total: salen todas, sin repetir', () => {
    const out = pick([rows('a', 1, 10, 1), [], rows('c', 3, 5, 3)]);
    expect(out.map((r) => r.id)).toEqual(['a0', 'c0', 'c1', 'c2']);
  });

  test('loadSamples a 90 días: una consulta por tercio y sentimiento, y la muestra llega repartida', async () => {
    const day = (ymd: string) => new Date(`${ymd}T16:00:00Z`);
    const c = spy({
      rowsFor: (q) => {
        if (!/LEFT JOIN LATERAL/.test(q.sql) || q.params[3] !== 'negativo') return [];
        const start = String(q.params[1]);
        const eng = start === '2026-09-10' ? 9000 : start === '2026-10-10' ? 5000 : 100;
        return Array.from({ length: SAMPLES_PER_SENTIMENT }, (_, i) => ({
          id: `${start}-${i}`, published_at: day(start), title: null, snippet: `texto ${i}`, engagement_score: eng - i, nlp_emotions: [],
        }));
      },
    });
    const samples = await loadSamples(c, AGENCY.id, '2026-09-10', '2026-12-08');
    const qs = mentionQueries(c.log);
    expect(qs).toHaveLength(9);
    expect(qs.filter((q) => q.params[3] === 'negativo').map((q) => q.params.slice(1, 3))).toEqual([
      ['2026-09-10', '2026-10-09'], ['2026-10-10', '2026-11-08'], ['2026-11-09', '2026-12-08'],
    ]);
    for (const q of qs) expect(STRICT_UNIVERSE.test(q.sql) && PR_DAY.test(q.sql)).toBe(true);
    expect(samples.negative).toHaveLength(20);
    expect(samples.negative.filter((s) => s.id!.startsWith('2026-11-09'))).toHaveLength(7); // antes: 0
    expect(samples.neutral).toEqual([]);
  });
});

describe('arreglo 5 — el texto se corta en fin de oración', () => {
  const sentence = (i: number) => `La oración número ${i} cuenta lo que pasó con el programa durante la semana.`;
  const long = Array.from({ length: 24 }, (_, i) => sentence(i + 1)).join(' '); // ~1,750 caracteres

  test('un texto de más de 1,400 caracteres termina en punto, no a media frase', () => {
    expect(long.length).toBeGreaterThan(1600);
    const out = clipAtSentence(long);
    expect(out.length).toBeLessThanOrEqual(TEXT_MAX_VISIBLE);
    expect(out.endsWith('.')).toBe(true);
    expect(long.startsWith(out)).toBe(true);
    // Corta en la ÚLTIMA oración que cabe: la siguiente ya no entraba.
    const next = long.slice(out.length).trim().split('. ')[0] + '.';
    expect(out.length + 1 + next.length).toBeGreaterThan(TEXT_MAX_VISIBLE);
    // El corte de antes dejaba la frase a medias.
    expect(long.slice(0, 1400).endsWith('.')).toBe(false);
  });

  test('un texto que cabe no se toca', () => {
    const short = 'El <strong>DF</strong> tuvo 1,501 menciones. La mayoría fue negativa.';
    expect(clipAtSentence(short)).toBe(short);
    expect(clipAtSentence('')).toBe('');
  });

  test('no parte una etiqueta: el tope se mide sobre el texto visible y se cierra lo abierto', () => {
    const tagged = Array.from({ length: 24 }, (_, i) => `La oración <strong>número ${i + 1}</strong> cuenta lo que pasó con el programa durante la semana.`).join(' ');
    const out = clipAtSentence(tagged);
    expect(visibleLength(out)).toBeLessThanOrEqual(TEXT_MAX_VISIBLE);
    expect(out.endsWith('.')).toBe(true);
    expect(out.match(/<strong>/g)!.length).toBe(out.match(/<\/strong>/g)!.length);
    expect(/<[^>]*$/.test(out)).toBe(false);
    // El corte de antes sí la partía cuando el carácter 1,400 caía dentro de la etiqueta.
    const broken = `${'x'.repeat(1395)} <strong>fin</strong>.`.slice(0, 1400);
    expect(/<[^>]*$/.test(broken)).toBe(true);
  });

  test('el fin de oración dentro de <strong> se lleva su cierre', () => {
    const text = `${'Palabra '.repeat(8).trim()}. <strong>Segunda oración entera.</strong> ${'Sobra '.repeat(40)}`;
    const out = clipAtSentence(text, 100);
    expect(out).toBe(`${'Palabra '.repeat(8).trim()}. <strong>Segunda oración entera.</strong>`);
  });

  test('un decimal no es fin de oración', () => {
    const text = `El riesgo subió a 0.58 en la semana y el neto bajó a 44.1 puntos. ${'Relleno '.repeat(30)}`;
    expect(clipAtSentence(text, 70)).toBe('El riesgo subió a 0.58 en la semana y el neto bajó a 44.1 puntos.');
  });

  test('una sola oración larguísima: corta por palabra, con puntos suspensivos y etiquetas cerradas', () => {
    const one = `Empieza <strong>${'palabra '.repeat(60)}</strong>`;
    const out = clipAtSentence(one, 120);
    expect(out.endsWith('…</strong>')).toBe(true);
    expect(visibleLength(out)).toBeLessThanOrEqual(121);
    expect(/palabr…/.test(out)).toBe(false); // no parte una palabra
  });
});
