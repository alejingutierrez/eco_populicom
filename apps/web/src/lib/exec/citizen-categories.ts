/**
 * Categorías ciudadanas (C2, dic-2026): una capa común por encima de los
 * tópicos de cada agencia, para poder leer el gabinete por TEMA y no solo por
 * agencia. Los tópicos son por agencia y no comparten nombres: «Energía y
 * Agua» existe en Gobernadora y no en DF.
 *
 * DOS DECISIONES:
 *
 *  · EL MAPA SE ESCRIBE A MANO, leyendo los tópicos reales de la tabla `topics`
 *    (leídos el 8-dic-2026: 51 tópicos de las cinco agencias activas). Es criterio
 *    editorial, no un cálculo: lo propone quien lo escribe y lo revisa
 *    producto. No se reclasifica ninguna mención.
 *  · VIVE EN CÓDIGO, no en una tabla. El spec proponía `citizen_categories` y
 *    una columna en `topics`; `exec-write` no acepta DDL y la taxonomía de cada
 *    agencia ya vive en código (`topics.ts`). Un tópico sin fila aquí queda
 *    «Sin categoría» y la prueba lo señala: al dar de alta una agencia o un
 *    tópico hay que añadirlo.
 *
 * Desde el 8-dic-2026 las categorías son las SEIS de la arquitectura
 * «citizen-first» (antes eran dieciséis, propuestas por quien escribió el mapa).
 *
 * `kind` separa lo que la gente recibe del gobierno (servicios) de la
 * conversación sobre el gobierno mismo (gestión, política): mezcladas, la
 * segunda tapa siempre a la primera por volumen.
 */

export type CitizenKind = 'servicio' | 'gobierno';

export interface CitizenCategory {
  key: string;
  name: string;
  kind: CitizenKind;
  /** La pregunta del ciudadano que la categoría contesta. */
  question: string;
  /** Lo que la categoría abarca cuando todas sus agencias estén conectadas. */
  covers: string;
}

/**
 * SON SEIS, y estas (8-dic-2026, decisión de producto: la arquitectura
 * «citizen-first» del gabinete). El orden es el de la presentación y es el que
 * pinta el Pulso ciudadano. No se añade una séptima: un tópico que no encaje se
 * discute con producto antes de tocar esta lista.
 */
export const CITIZEN_CATEGORIES: readonly CitizenCategory[] = [
  { key: 'economia-bolsillo', name: 'Economía y Bolsillo', kind: 'servicio', question: '¿Puedo vivir aquí?',
    covers: 'DDEC, Vivienda, Familia (PAN), Hacienda, Trabajo, Junta de Planificación' },
  { key: 'servicios-basicos', name: 'Servicios Básicos', kind: 'servicio', question: '¿Esto siquiera funciona?',
    covers: 'AEE/LUMA, AAA, DTOP, ATM, Junta Reglamentadora de Telecomunicaciones' },
  { key: 'seguridad', name: 'Seguridad', kind: 'servicio', question: '¿Estoy seguro?',
    covers: 'Seguridad Pública, Policía, Corrección, Familia (violencia), Manejo de Emergencias' },
  { key: 'salud-bienestar', name: 'Salud y Bienestar', kind: 'servicio', question: '¿Puedo cuidar a los míos?',
    covers: 'Departamento de Salud, ASES, ASSMCA, ProSalud' },
  { key: 'educacion-futuro', name: 'Educación y Futuro', kind: 'servicio', question: '¿Tienen mis hijos oportunidad aquí?',
    covers: 'Educación, UPR, programas de juventud, instituciones técnicas' },
  { key: 'gobierno-integridad', name: 'Gobierno e Integridad', kind: 'gobierno', question: '¿Confío en quien gobierna?',
    covers: 'Oficina de Ética Gubernamental, Contraloría, OGP, Fortaleza, debate sobre la Junta Fiscal' },
];

/**
 * Red de seguridad, NO una séptima categoría: solo aparece si un tópico nuevo
 * llega sin fila en el mapa (la prueba lo impide para los tópicos conocidos).
 */
export const OTHER_CATEGORY = 'otros';
const OTHER: CitizenCategory = { key: OTHER_CATEGORY, name: 'Sin categoría', kind: 'gobierno', question: '', covers: '' };

/**
 * agencia → tópico (slug) → categoría. Criterios que no son obvios:
 *  · Familia se reparte como en la presentación: PAN y ayudas van a Economía y
 *    Bolsillo; la protección de menores (maltrato, violencia), a Seguridad.
 *  · El cuido y desarrollo de la niñez (ACUDEN, Head Start) va a Educación y
 *    Futuro; el cuido de adultos mayores, a Salud y Bienestar.
 *  · Los permisos van a Economía y Bolsillo: son el trámite de quien abre un negocio.
 *  · Obras e infraestructura (carreteras, DTOP) y energía y agua van a Servicios Básicos.
 *  · Emergencias y desastres va a Seguridad (Manejo de Emergencias).
 *  · La gestión de cada jefe de agencia, las controversias, la legislación
 *    general, la política y el estatus van a Gobierno e Integridad.
 */
export const TOPIC_CATEGORY: Record<string, Record<string, string>> = {
  // AAA es la agencia de Servicios Básicos: su operación va ahí; su
  // administración y sus pleitos con otras agencias, a Gobierno e Integridad.
  aaa: {
    'averias-interrupciones': 'servicios-basicos',
    'calidad-agua': 'servicios-basicos',
    'crisis-emergencias': 'servicios-basicos',
    'impacto-comunitario': 'servicios-basicos',
    'infraestructura': 'servicios-basicos',
    'medio-ambiente': 'servicios-basicos',
    'servicio-cliente': 'servicios-basicos',
    'gestion-administracion': 'gobierno-integridad',
    'conflictos-inter-agencia': 'gobierno-integridad',
    'legislacion': 'gobierno-integridad',
  },
  // Secretaría de la Gobernación: toda su conversación es sobre el gobierno mismo.
  sgpr: {
    'aafaf-finanzas': 'gobierno-integridad',
    'controversias-escrutinio': 'gobierno-integridad',
    'gestion-gobernanza': 'gobierno-integridad',
    'imagen-liderazgo': 'gobierno-integridad',
    'nombramientos': 'gobierno-integridad',
    'politank-cabildeo': 'gobierno-integridad',
    'politica-partidista': 'gobierno-integridad',
    'politicas-publicas': 'gobierno-integridad',
    'relaciones-federales': 'gobierno-integridad',
    'relacion-legislatura': 'gobierno-integridad',
  },
  ddecpr: {
    'gestion-secretario': 'gobierno-integridad',
    'incentivos-economicos': 'economia-bolsillo',
    'desarrollo-empresarial': 'economia-bolsillo',
    'criticas-controversias': 'gobierno-integridad',
    'empleo-fuerza-laboral': 'economia-bolsillo',
    'permisos-reforma': 'economia-bolsillo',
    'inversion-extranjera': 'economia-bolsillo',
    'legislacion-economica': 'economia-bolsillo',
    'comercio-exterior': 'economia-bolsillo',
    'turismo-economia': 'economia-bolsillo',
  },
  df: {
    'controversia-adsef': 'gobierno-integridad',
    'gestion-secretaria': 'gobierno-integridad',
    'asistencia-social': 'economia-bolsillo',
    'proteccion-menores': 'seguridad',
    'operacion-presupuesto': 'gobierno-integridad',
    'iniciativas-comunicacion': 'gobierno-integridad',
    'cuido-ninez-acuden': 'educacion-futuro',
    'legislacion-politica-publica': 'gobierno-integridad',
    'adultos-mayores-cuido': 'salud-bienestar',
  },
  gobernadora: {
    'gestion-institucional-personal': 'gobierno-integridad',
    'criticas-controversias': 'gobierno-integridad',
    'economia-fiscal': 'economia-bolsillo',
    'energia-agua': 'servicios-basicos',
    'legislacion-accion-ejecutiva': 'gobierno-integridad',
    'politica-pnp-estatus': 'gobierno-integridad',
    'infraestructura-obras': 'servicios-basicos',
    'relacion-federal-trump': 'gobierno-integridad',
    'gestion-gabinete': 'gobierno-integridad',
    'emergencias-desastres': 'seguridad',
    'seguridad-criminalidad': 'seguridad',
    'relaciones-internacionales': 'gobierno-integridad',
  },
};

const BY_KEY = new Map(CITIZEN_CATEGORIES.map((c) => [c.key, c]));

export function citizenCategory(key: string): CitizenCategory {
  return BY_KEY.get(key) ?? OTHER;
}

/** Categoría de un tópico de una agencia; lo que no está en el mapa queda sin categoría. */
export function categoryOfTopic(agencySlug: string, topicSlug: string): string {
  return TOPIC_CATEGORY[agencySlug]?.[topicSlug] ?? OTHER_CATEGORY;
}
