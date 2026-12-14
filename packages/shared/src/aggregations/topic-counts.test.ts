/**
 * MET-04: conteo único por tópico. Corre con:
 *   node_modules/.bin/tsx --test packages/shared/src/aggregations/topic-counts.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTopicCounts, PRIMARY_TOPIC_ORDER_SQL, topicCountsQuery } from './topic-counts';
import { universeFilterSql } from '../universe';

const flat = (s: string) => s.replace(/\s+/g, ' ');

test('usa el desempate canónico y el filtro de universo de quien llama', () => {
  const q = topicCountsQuery('ag', { startYmd: '2026-12-01', endYmd: '2026-12-07' });
  assert.ok(q.text.includes(PRIMARY_TOPIC_ORDER_SQL));
  assert.ok(flat(q.text).includes(flat(universeFilterSql(undefined, 'm.'))));
  assert.deepEqual(q.values, ['ag', '2026-12-01', '2026-12-07']);
  const strict = topicCountsQuery('ag', { startYmd: 'a', endYmd: 'b' }, { strictUniverse: true });
  assert.ok(flat(strict.text).includes("m.nlp_pertinence IN ('alta','media')"));
  assert.ok(!flat(strict.text).includes("<> 'baja'"));
});

test('ventana por días de Puerto Rico o por instantes', () => {
  const days = topicCountsQuery('ag', { startYmd: '2026-12-01', endYmd: '2026-12-07' });
  assert.match(days.text, /AT TIME ZONE 'America\/Puerto_Rico'\)::date >= \$2::date/);
  const since = new Date('2026-12-01T04:00:00Z');
  const inst = topicCountsQuery('ag', { since, until: '2026-12-08T03:59:59Z' });
  assert.match(inst.text, /m\.published_at >= \$2 AND m\.published_at <= \$3/);
  assert.deepEqual(inst.values, ['ag', since.toISOString(), '2026-12-08T03:59:59Z']);
  const open = topicCountsQuery('ag', { since });
  assert.ok(!open.text.includes('$3'));
});

test('«aparece en» cuenta menciones distintas del mismo universo que el principal', () => {
  const q = flat(topicCountsQuery('ag', { startYmd: 'a', endYmd: 'b' }).text);
  assert.ok(q.includes('COUNT(DISTINCT u.id)::int AS appears_in FROM universe u JOIN mention_topics mt ON mt.mention_id = u.id'));
  // Parte de `appears`: un tópico solo secundario también sale (primary = 0).
  assert.ok(q.includes('FROM appears a JOIN topics t ON t.id = a.topic_id LEFT JOIN primaries p'));
});

test('devuelve números y conserva los tópicos solo secundarios', async () => {
  const client = { query: async () => ({ rows: [
    { topic_id: '3', slug: 'gestion', topic: 'Gestión', primary_count: '77', appears_in: '326', negative: '10', neutral: '50', positive: '17' },
    { topic_id: 9, slug: 'solo-sec', topic: 'Solo secundario', primary_count: 0, appears_in: 4, negative: 0, neutral: 0, positive: 0 },
  ] }) };
  const rows = await loadTopicCounts(client as any, 'ag', { startYmd: 'a', endYmd: 'b' });
  assert.deepEqual(rows[0], { topicId: 3, slug: 'gestion', topic: 'Gestión', primary: 77, appearsIn: 326, negative: 10, neutral: 50, positive: 17 });
  assert.equal(rows[1].primary, 0);
  assert.equal(rows[1].appearsIn, 4);
  assert.ok(rows.every((r) => r.appearsIn >= r.primary));
});
