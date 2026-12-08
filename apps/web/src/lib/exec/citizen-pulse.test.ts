import { MIN_WINDOW_MENTIONS, type DailyAggregates } from '@eco/shared';
import { buildCitizenPulse, type PulseDayRow } from './citizen-pulse';
import { CITIZEN_CATEGORIES } from './citizen-categories';

const W = { startYmd: '2026-12-01', endYmd: '2026-12-07' };

function agg(total: number, pos: number, neg: number): DailyAggregates {
  return {
    totalMentions: total, positiveCount: pos, neutralCount: total - pos - neg, negativeCount: neg,
    highPertinenceCount: total, relevantMentionsCount: total, relevantNegativeCount: neg,
    totalLikes: total * 2, totalComments: total, totalShares: total, totalReach: total * 100,
    totalImpact: 0, totalEngagementScore: total * 4,
  };
}
const row = (over: Partial<PulseDayRow>): PulseDayRow => ({ agencySlug: 'gobernadora', category: 'servicios-basicos', day: '2026-12-03', agg: agg(40, 5, 10), ...over });

describe('pulso ciudadano', () => {
  it('salen siempre las seis, en su orden, aunque no haya una sola mención', () => {
    const p = buildCitizenPulse({ rows: [], ...W });
    expect(p.categories.map((c) => c.key)).toEqual(CITIZEN_CATEGORIES.map((c) => c.key));
    expect(p.categories).toHaveLength(6);
    for (const c of p.categories) {
      expect(c.total).toBe(0);
      expect(c.bhi).toBeNull();
      expect(c.crisisBand).toBeNull();
      expect(c.agencies).toEqual([]);
    }
  });

  it('suma la ventana entre agencias y anota quién la mueve, de más a menos', () => {
    const p = buildCitizenPulse({
      ...W,
      rows: [
        row({ agencySlug: 'gobernadora', day: '2026-12-02', agg: agg(30, 3, 9) }),
        row({ agencySlug: 'gobernadora', day: '2026-12-05', agg: agg(20, 2, 6) }),
        row({ agencySlug: 'ddecpr', day: '2026-12-05', agg: agg(60, 30, 3) }),
      ],
    });
    const c = p.categories.find((x) => x.key === 'servicios-basicos')!;
    expect(c.total).toBe(110);
    expect(c.negative).toBe(18);
    expect(c.agencies.map((a) => [a.slug, a.n])).toEqual([['ddecpr', 60], ['gobernadora', 50]]);
    expect(c.bhi).not.toBeNull();
    expect(c.nss).toBeCloseTo(((35 - 18) / 110) * 100, 1);
    expect(c.display.bhi.value).toMatch(/\/ 10$/);
  });

  it('los días anteriores son historia: no entran al conteo de la ventana ni a sus agencias', () => {
    const p = buildCitizenPulse({
      ...W,
      rows: [row({ day: '2026-11-20', agg: agg(500, 0, 400) }), row({ day: '2026-12-03', agg: agg(40, 5, 10) })],
    });
    const c = p.categories.find((x) => x.key === 'servicios-basicos')!;
    expect(c.total).toBe(40);
    expect(c.agencies).toEqual([{ slug: 'gobernadora', label: expect.any(String), n: 40 }]);
  });

  it('con muestra pequeña da los conteos y calla los índices', () => {
    const n = MIN_WINDOW_MENTIONS - 1;
    const p = buildCitizenPulse({ ...W, rows: [row({ agg: agg(n, 0, n) })] });
    const c = p.categories.find((x) => x.key === 'servicios-basicos')!;
    expect(c.total).toBe(n);
    expect(c.lowSample).toBe(true);
    expect(c.bhi).toBeNull();
    expect(c.crisis).toBeNull();
  });

  it('una categoría que no es de las seis no aparece', () => {
    const p = buildCitizenPulse({ ...W, rows: [row({ category: 'otros' })] });
    expect(p.categories.every((c) => c.total === 0)).toBe(true);
  });
});
