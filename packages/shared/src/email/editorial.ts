/**
 * Textos editoriales de los correos «Primera plana» (dic 2026).
 *
 * El rediseño pone el titular primero y saca las cifras de la prosa: el texto
 * cuenta qué pasó, quién lo dijo y qué sigue abierto; los conteos y las
 * variaciones viven en las tarjetas y las tablas. Estos son los campos de
 * texto que ese diseño añade a lo que ya escribía el motor (titular, párrafo,
 * viñetas, insights y comparación).
 *
 * Los escribe el motor (`composer/`, perfiles `daily` y `weekly`) y los pintan
 * `render-daily-report` y `render-weekly-summary`. Todos son opcionales: si
 * uno falta o llega vacío, su bloque no se emite y el correo se lee igual (un
 * bundle viejo del lambda, el camino legacy o un borrador degradado no lo
 * rompen).
 */
export interface EditorialText {
  /** Bajada bajo el titular: 1 o 2 oraciones, sin cifras. */
  deck?: string | null;
  /** Segundo párrafo, rotulado «El contexto.»: qué venía de antes o quién más intervino. */
  context?: string | null;
  /** «Atención prioritaria sugerida». Vacío o ausente: el bloque no se emite. */
  attention?: string | null;
  /**
   * Un texto por asunto abierto, en el MISMO orden que `openIssues.issues`:
   * «Tema corto: punto que sigue abierto». Si falta el de un asunto, el correo
   * usa el nombre que trae el asunto.
   */
  issueTitles?: Array<string | null> | null;
  /** Qué pasó en los días con más menciones: «Martes 1: …» (máximo 3). */
  peaks?: string[] | null;
}

const stripTags = (s: string) => s.replace(/<[^>]+>/g, '');

/**
 * Convención de las viñetas y de «Qué cambió»: el ítem abre con su titular
 * entre `<strong>` y sigue con el texto. «<strong>Titular</strong> Texto…» →
 * `{ title, body }`. Sin `<strong>` inicial (texto legacy o el modelo no lo
 * puso), `title` es null y `body` trae el ítem completo.
 */
export function splitLeadStrong(html: string | null | undefined): { title: string | null; body: string } {
  const s = (html ?? '').trim();
  const m = s.match(/^<strong>([\s\S]*?)<\/strong>\s*[.:—–-]?\s*([\s\S]*)$/i);
  if (!m) return { title: null, body: s };
  const title = stripTags(m[1]).trim().replace(/[.:]\s*$/, '');
  if (!title) return { title: null, body: s };
  // Más de 14 palabras no es un titular: es énfasis al inicio del texto.
  if (title.split(/\s+/).length > 14) return { title: null, body: s };
  return { title, body: m[2].trim() };
}

/** «Tema: punto abierto» → `{ topic, question }`. Sin dos puntos, todo es el tema. */
export function splitIssueTitle(text: string | null | undefined): { topic: string; question: string | null } | null {
  const s = stripTags(text ?? '').trim();
  if (!s) return null;
  const i = s.indexOf(':');
  if (i <= 0 || i > 60) return { topic: s, question: null };
  const topic = s.slice(0, i).trim();
  const question = s.slice(i + 1).trim().replace(/\.$/, '');
  return topic ? { topic, question: question || null } : null;
}

/** «Martes 1: qué pasó» → `{ day, text }`. Sin dos puntos cerca del inicio, `day` es null. */
export function splitPeak(text: string | null | undefined): { day: string | null; text: string } | null {
  const s = (text ?? '').trim();
  if (!stripTags(s).trim()) return null;
  const i = s.indexOf(':');
  if (i <= 0 || i > 24) return { day: null, text: s };
  const day = stripTags(s.slice(0, i)).trim();
  const rest = s.slice(i + 1).trim();
  return rest ? { day, text: rest } : null;
}
