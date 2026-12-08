import { buildCitizenLens, voiceTypeOf, LENS_MIN_NET, type LensRow } from './citizen-lens';
import { CITIZEN_CATEGORIES, TOPIC_CATEGORY, categoryOfTopic, OTHER_CATEGORY } from './citizen-categories';

// Tópicos de la tabla `topics` de las agencias activas, leídos de
// producción el 8-dic-2026. Si se añade o se renombra un tópico, esta lista y
// el mapa cambian a la vez: un tópico sin categoría queda sin categoría y la prueba falla.
const TOPICS_EN_BASE: Record<string, string[]> = {
  aaa: ['averias-interrupciones', 'calidad-agua', 'conflictos-inter-agencia', 'crisis-emergencias', 'gestion-administracion',
    'impacto-comunitario', 'infraestructura', 'legislacion', 'medio-ambiente', 'servicio-cliente'],
  sgpr: ['aafaf-finanzas', 'controversias-escrutinio', 'gestion-gobernanza', 'imagen-liderazgo', 'nombramientos',
    'politank-cabildeo', 'politica-partidista', 'politicas-publicas', 'relaciones-federales', 'relacion-legislatura'],
  ddecpr: ['gestion-secretario', 'incentivos-economicos', 'desarrollo-empresarial', 'criticas-controversias',
    'empleo-fuerza-laboral', 'permisos-reforma', 'inversion-extranjera', 'legislacion-economica', 'comercio-exterior', 'turismo-economia'],
  df: ['controversia-adsef', 'gestion-secretaria', 'asistencia-social', 'proteccion-menores', 'operacion-presupuesto',
    'iniciativas-comunicacion', 'cuido-ninez-acuden', 'legislacion-politica-publica', 'adultos-mayores-cuido'],
  gobernadora: ['gestion-institucional-personal', 'criticas-controversias', 'economia-fiscal', 'energia-agua',
    'legislacion-accion-ejecutiva', 'politica-pnp-estatus', 'infraestructura-obras', 'relacion-federal-trump',
    'gestion-gabinete', 'emergencias-desastres', 'seguridad-criminalidad', 'relaciones-internacionales'],
};

const W = { startYmd: '2026-12-01', endYmd: '2026-12-07', prevStartYmd: '2026-11-24', prevEndYmd: '2026-11-30' };

function row(over: Partial<LensRow>): LensRow {
  return {
    agencySlug: 'gobernadora', agencyName: 'Gobernadora de Puerto Rico', resourceId: 'r1', day: '2026-12-03',
    pageType: 'facebook', author: 'Una Persona', domain: 'facebook.com', sentiment: 'neutral',
    emotions: [], topics: ['energia-agua'], municipalities: [], interactions: 0, ...over,
  };
}

describe('categorías ciudadanas', () => {
  it('todo tópico de las agencias con recogida tiene categoría, y la categoría existe', () => {
    const keys = new Set(CITIZEN_CATEGORIES.map((c) => c.key));
    for (const [agency, slugs] of Object.entries(TOPICS_EN_BASE)) {
      for (const slug of slugs) {
        const cat = categoryOfTopic(agency, slug);
        expect({ agency, slug, cat }).not.toEqual({ agency, slug, cat: OTHER_CATEGORY });
        expect(keys.has(cat)).toBe(true);
      }
      // Y al revés: el mapa no arrastra tópicos que ya no existen.
      expect(Object.keys(TOPIC_CATEGORY[agency]).sort()).toEqual([...slugs].sort());
    }
  });

  it('son las seis categorías de la arquitectura ciudadana, en su orden, cada una con su pregunta', () => {
    expect(CITIZEN_CATEGORIES.map((c) => c.name)).toEqual([
      'Economía y Bolsillo', 'Servicios Básicos', 'Seguridad', 'Salud y Bienestar', 'Educación y Futuro', 'Gobierno e Integridad',
    ]);
    for (const c of CITIZEN_CATEGORIES) expect(c.question).toMatch(/^¿.+\?$/);
  });

  it('un tópico desconocido queda sin categoría, no en una de las seis', () => {
    expect(categoryOfTopic('df', 'no-existe')).toBe(OTHER_CATEGORY);
    expect(categoryOfTopic('agencia-nueva', 'energia-agua')).toBe(OTHER_CATEGORY);
  });
});

describe('quién publica', () => {
  const base = { domain: 'facebook.com', agencySlug: 'df', agencyName: 'Departamento de la Familia' };
  it('separa a las personas de las páginas', () => {
    expect(voiceTypeOf({ ...base, author: 'Departamento de la Familia', pageType: 'facebook_public' })).toBe('propia');
    expect(voiceTypeOf({ ...base, author: 'Partido Nuevo Progresista', pageType: 'facebook_public' })).toBe('institucion');
    expect(voiceTypeOf({ ...base, author: 'Municipio de Aguas Buenas', pageType: 'facebook_public' })).toBe('institucion');
    expect(voiceTypeOf({ ...base, author: 'desarrollopr', pageType: 'instagram_public' })).toBe('institucion');
    expect(voiceTypeOf({ ...base, author: 'NotiCel', pageType: 'facebook_public' })).toBe('medio');
    expect(voiceTypeOf({ ...base, author: 'Jay Fonseca', pageType: 'facebook_public' })).toBe('medio');
    expect(voiceTypeOf({ ...base, author: 'Una Página Cualquiera', pageType: 'facebook_public' })).toBe('pagina');
    expect(voiceTypeOf({ ...base, author: 'Fulana de Tal', pageType: 'facebook' })).toBe('persona');
    expect(voiceTypeOf({ ...base, author: 'usuario123', pageType: 'reddit' })).toBe('persona');
  });
});

describe('lente ciudadano', () => {
  it('cuenta una vez la publicación que está en dos agencias', () => {
    const lens = buildCitizenLens({
      ...W, prevCovered: true,
      rows: [
        row({ resourceId: 'a', agencySlug: 'gobernadora', topics: ['energia-agua'], interactions: 10 }),
        row({ resourceId: 'a', agencySlug: 'df', agencyName: 'Departamento de la Familia', topics: ['asistencia-social'], interactions: 10 }),
        row({ resourceId: 'b', agencySlug: 'gobernadora', topics: ['energia-agua'] }),
      ],
    });
    expect(lens.totals.social).toBe(2);
    expect(lens.totals.shared).toBe(1);
    expect(lens.totals.interactions).toBe(10);
    const agua = lens.categories.find((c) => c.key === 'servicios-basicos')!;
    expect(agua.n).toBe(2);
    expect(lens.categories.find((c) => c.key === 'economia-bolsillo')!.n).toBe(1);
  });

  it('dos agencias en la MISMA categoría: una publicación, dos agencias anotadas', () => {
    const lens = buildCitizenLens({
      ...W, prevCovered: true,
      rows: [
        row({ resourceId: 'a', agencySlug: 'gobernadora', topics: ['criticas-controversias'] }),
        row({ resourceId: 'a', agencySlug: 'ddecpr', agencyName: 'DDEC', topics: ['criticas-controversias'] }),
      ],
    });
    const c = lens.categories.find((x) => x.key === 'gobierno-integridad')!;
    expect(c.n).toBe(1);
    expect(c.agencies.map((a) => a.slug).sort()).toEqual(['ddecpr', 'gobernadora']);
  });

  it('una publicación con dos tópicos de la misma categoría cuenta una vez; de dos categorías, en las dos', () => {
    const lens = buildCitizenLens({
      ...W, prevCovered: true,
      rows: [row({ resourceId: 'a', topics: ['gestion-gabinete', 'legislacion-accion-ejecutiva', 'energia-agua'] })],
    });
    expect(lens.categories.find((c) => c.key === 'gobierno-integridad')!.n).toBe(1);
    expect(lens.categories.find((c) => c.key === 'servicios-basicos')!.n).toBe(1);
    expect(lens.totals.social).toBe(1);
  });

  it('personas aparte de páginas, y neto solo con muestra suficiente', () => {
    const rows: LensRow[] = [];
    for (let i = 0; i < LENS_MIN_NET; i++) {
      rows.push(row({ resourceId: `m${i}`, author: 'NotiCel', pageType: 'facebook_public', sentiment: i < 2 ? 'negativo' : 'neutral' }));
    }
    rows.push(row({ resourceId: 'p1', sentiment: 'negativo', emotions: ['enojo'], municipalities: ['Ponce'] }));
    rows.push(row({ resourceId: 'p2', sentiment: 'negativo', emotions: ['enojo', 'frustración'], municipalities: ['Ponce', 'Caguas'] }));
    const c = buildCitizenLens({ ...W, prevCovered: true, rows }).categories[0];
    expect(c.n).toBe(LENS_MIN_NET + 2);
    expect(c.people).toBe(2);
    expect(c.net).toBe(-40);
    expect(c.peopleNet).toBeNull();
    expect(c.emotion).toEqual({ name: 'enojo', n: 2 });
    expect(c.municipalities[0]).toEqual({ name: 'Ponce', n: 2 });
  });

  it('el periodo anterior solo se da si está cubierto entero', () => {
    const rows = [row({ resourceId: 'a' }), row({ resourceId: 'v', day: '2026-11-25' }), row({ resourceId: 'fuera', day: '2026-11-01' })];
    expect(buildCitizenLens({ ...W, prevCovered: true, rows }).categories[0].prevN).toBe(1);
    expect(buildCitizenLens({ ...W, prevCovered: false, rows }).categories[0].prevN).toBeNull();
    expect(buildCitizenLens({ ...W, prevCovered: true, rows }).totals.social).toBe(1);
  });

  it('series diarias y voces por tema, alineadas con los días de la ventana', () => {
    const lens = buildCitizenLens({
      ...W, prevCovered: true,
      rows: [
        row({ resourceId: 'a', day: '2026-12-01', sentiment: 'negativo', emotions: ['enojo'] }),
        row({ resourceId: 'b', day: '2026-12-01', author: 'NotiCel', pageType: 'facebook_public' }),
        row({ resourceId: 'c', day: '2026-12-07', sentiment: 'negativo', emotions: ['enojo', 'frustración'] }),
      ],
    });
    expect(lens.days).toEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07']);
    const c = lens.categories[0];
    expect(c.daily).toEqual([2, 0, 0, 0, 0, 0, 1]);
    expect(c.dailyNegative).toEqual([1, 0, 0, 0, 0, 0, 1]);
    expect(c.voices.persona).toBe(2);
    expect(c.voices.medio).toBe(1);
    expect(c.emotions[0]).toEqual({ name: 'enojo', n: 2 });
    expect(c.daily.reduce((x, y) => x + y, 0)).toBe(c.n);
  });

  it('no devuelve autores', () => {
    const lens = buildCitizenLens({ ...W, prevCovered: true, rows: [row({ author: 'Fulana de Tal' })] });
    expect(JSON.stringify(lens)).not.toContain('Fulana');
  });
});
