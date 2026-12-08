/**
 * Categorías ciudadanas (C2, dic-2026): una capa común por encima de los
 * tópicos de cada agencia, para poder leer el gabinete por TEMA y no solo por
 * agencia. Los tópicos son por agencia y no comparten nombres: «Energía y
 * Agua» existe en Gobernadora y no en DF.
 *
 * DOS DECISIONES:
 *
 *  · EL MAPA SE ESCRIBE A MANO, leyendo los tópicos reales de la tabla `topics`
 *    (leídos el 8-dic-2026: 31 tópicos de DDEC, DF y Gobernadora). Es criterio
 *    editorial, no un cálculo: lo propone quien lo escribe y lo revisa
 *    producto. No se reclasifica ninguna mención.
 *  · VIVE EN CÓDIGO, no en una tabla. El spec proponía `citizen_categories` y
 *    una columna en `topics`; `exec-write` no acepta DDL y la taxonomía de cada
 *    agencia ya vive en código (`topics.ts`). Un tópico sin fila aquí cae en
 *    «Otros asuntos» y la prueba lo señala: al dar de alta una agencia o un
 *    tópico hay que añadirlo.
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
}

export const CITIZEN_CATEGORIES: readonly CitizenCategory[] = [
  { key: 'agua-luz', name: 'Agua y luz', kind: 'servicio' },
  { key: 'economia-empleo', name: 'Economía y empleo', kind: 'servicio' },
  { key: 'permisos-tramites', name: 'Permisos y trámites', kind: 'servicio' },
  { key: 'familia-ninez', name: 'Familia y niñez', kind: 'servicio' },
  { key: 'ayudas-sociales', name: 'Ayudas y asistencia social', kind: 'servicio' },
  { key: 'adultos-mayores', name: 'Adultos mayores', kind: 'servicio' },
  { key: 'seguridad', name: 'Seguridad', kind: 'servicio' },
  { key: 'infraestructura-transporte', name: 'Infraestructura y transporte', kind: 'servicio' },
  { key: 'emergencias', name: 'Emergencias y desastres', kind: 'servicio' },
  // Sin tópicos hoy (ninguna agencia activa los cubre); quedan declaradas para
  // que la próxima agencia no obligue a renombrar las demás.
  { key: 'salud', name: 'Salud', kind: 'servicio' },
  { key: 'educacion', name: 'Educación', kind: 'servicio' },
  { key: 'vivienda', name: 'Vivienda', kind: 'servicio' },
  { key: 'corrupcion-transparencia', name: 'Corrupción y transparencia', kind: 'gobierno' },
  { key: 'gestion-publica', name: 'Gestión del gobierno', kind: 'gobierno' },
  { key: 'politica-estatus', name: 'Política y estatus', kind: 'gobierno' },
  { key: 'otros', name: 'Otros asuntos', kind: 'gobierno' },
];

export const OTHER_CATEGORY = 'otros';

/** agencia → tópico (slug) → categoría. */
export const TOPIC_CATEGORY: Record<string, Record<string, string>> = {
  ddecpr: {
    'gestion-secretario': 'gestion-publica',
    'incentivos-economicos': 'economia-empleo',
    'desarrollo-empresarial': 'economia-empleo',
    'criticas-controversias': 'corrupcion-transparencia',
    'empleo-fuerza-laboral': 'economia-empleo',
    'permisos-reforma': 'permisos-tramites',
    'inversion-extranjera': 'economia-empleo',
    'legislacion-economica': 'gestion-publica',
    'comercio-exterior': 'economia-empleo',
    'turismo-economia': 'economia-empleo',
  },
  df: {
    'controversia-adsef': 'corrupcion-transparencia',
    'gestion-secretaria': 'gestion-publica',
    'asistencia-social': 'ayudas-sociales',
    'proteccion-menores': 'familia-ninez',
    'operacion-presupuesto': 'gestion-publica',
    'iniciativas-comunicacion': 'gestion-publica',
    'cuido-ninez-acuden': 'familia-ninez',
    'legislacion-politica-publica': 'gestion-publica',
    'adultos-mayores-cuido': 'adultos-mayores',
  },
  gobernadora: {
    'gestion-institucional-personal': 'gestion-publica',
    'criticas-controversias': 'corrupcion-transparencia',
    'economia-fiscal': 'economia-empleo',
    'energia-agua': 'agua-luz',
    'legislacion-accion-ejecutiva': 'gestion-publica',
    'politica-pnp-estatus': 'politica-estatus',
    'infraestructura-obras': 'infraestructura-transporte',
    'relacion-federal-trump': 'politica-estatus',
    'gestion-gabinete': 'gestion-publica',
    'emergencias-desastres': 'emergencias',
    'seguridad-criminalidad': 'seguridad',
    'relaciones-internacionales': 'politica-estatus',
  },
};

const BY_KEY = new Map(CITIZEN_CATEGORIES.map((c) => [c.key, c]));

export function citizenCategory(key: string): CitizenCategory {
  return BY_KEY.get(key) ?? BY_KEY.get(OTHER_CATEGORY)!;
}

/** Categoría de un tópico de una agencia; lo que no está en el mapa va a «Otros asuntos». */
export function categoryOfTopic(agencySlug: string, topicSlug: string): string {
  return TOPIC_CATEGORY[agencySlug]?.[topicSlug] ?? OTHER_CATEGORY;
}
