/**
 * Cifras en la prosa (correos «Primera plana», dic 2026).
 *
 * El correo ya muestra los conteos, los porcentajes y las variaciones en sus
 * tarjetas, sus tablas y su gráfica. La prosa cuenta qué pasó y quién lo dijo:
 * no repite cuántas menciones hubo ni compara volúmenes. Este módulo es el
 * detector por código de lo que no debe salir en el texto de un perfil
 * editorial (`daily`, `weekly`):
 *
 *   - conteos de menciones: «32 menciones», «cuatro negativas», «cientos de menciones»;
 *   - porcentajes: «18 %», «37 por ciento» (salvo los que constan en las muestras);
 *   - volumen: «el volumen del día», «menor volumen»;
 *   - posición de un día: «el día de menor volumen», «el día con más menciones», «día pico»;
 *   - comparaciones: «más menciones que el jueves», «el doble de menciones», «la mayor parte de las menciones»;
 *   - variaciones: «las menciones bajaron», «subió la negatividad», «una caída del volumen».
 *
 * NO marca la cifra que es el hecho mismo y viene de la fuente: «13 medidas»,
 * «siete alcaldías», «Ley 239-2026», «2028», «4,000 manifestantes», un monto,
 * una fecha, una hora. Que esa cifra conste en las muestras lo comprueba el
 * lint (`cifra_sin_fuente`), no este módulo.
 *
 * Funciones puras sobre texto; no conocen el borrador ni el paquete de hechos.
 */

const B = '(?<![\\p{L}\\p{N}])'; // inicio de palabra
const E = '(?![\\p{L}\\p{N}])'; // fin de palabra
const re = (src: string, flags = 'giu') => new RegExp(src, flags);

const NUM = '\\d[\\d.,]*';
const UNIT_WORD = 'un[oa]?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve';
const NUM_WORD_LIST = `dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|diecis[eé]is|diecisiete|dieciocho|diecinueve|veinte|veinti(?:[uú]n[oa]?|d[oó]s|tr[eé]s|cuatro|cinco|s[eé]is|siete|ocho|nueve)|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien|ciento|doscient[oa]s|trescient[oa]s|cuatrocient[oa]s|quinient[oa]s|seiscient[oa]s|setecient[oa]s|ochocient[oa]s|novecient[oa]s|mil`;
const NUM_WORD_TAIL = `(?:\\s+y\\s+(?:${UNIT_WORD}))?`;
/** De «dos» en adelante: «una mención» no es un conteo que valga la pena marcar. */
const NUM_WORD = `(?:${NUM_WORD_LIST})${NUM_WORD_TAIL}`;
const QTY = `(?:${NUM}|${NUM_WORD}|(?:decenas|docenas|cientos|centenares|miles)\\s+de)`;

/** Sustantivos de la conversación medida (lo que el correo cuenta en sus tarjetas). */
const CONV_NOUN = 'menciones|comentarios|publicaciones|notas|reacciones|interacciones';
const SENT_ADJ = 'negativ[oa]s|positiv[oa]s|neutrales|neutr[oa]s';

// ------------------------------------------------------------------ conteos, días y comparaciones

const COUNT_RES: readonly RegExp[] = [
  // «32 menciones», «5 de las menciones», «tres nuevas menciones», «cientos de menciones».
  /* @__PURE__ */ re(`${B}${QTY}\\s+(?:de\\s+(?:las\\s+)?)?(?:\\p{L}+\\s+)?menci(?:ones|[oó]n)${E}`),
  // «4 negativas», «dos menciones positivas», «12 comentarios negativos». Sin el
  // sustantivo solo en femenino («las 4 negativas»): «13 positivos a dengue» es del hecho.
  /* @__PURE__ */ re(`${B}${QTY}\\s+(?:(?:${CONV_NOUN})\\s+(?:${SENT_ADJ})|(?:negativas|positivas|neutrales))${E}`),
  // «el número de menciones», «el total de menciones», «la cantidad de comentarios».
  /* @__PURE__ */ re(`${B}(?:n[uú]mero|total|cantidad|conteo|cifra)\\s+de\\s+(?:${CONV_NOUN})${E}`),
  // «la única mención», «la única crítica del domingo», «la única reacción negativa»: es un conteo de uno.
  /* @__PURE__ */ re(`${B}[uú]nic[oa]s?\\s+(?:menci(?:ones|[oó]n)|cr[ií]ticas?|reacci(?:ones|[oó]n)|comentarios?|(?:\\p{L}+\\s+)?(?:negativ[oa]s?|positiv[oa]s?|neutral(?:es)?))${E}`),
];

const DAY_RANK_RES: readonly RegExp[] = [
  // «el día de menor volumen», «la jornada con más menciones», «el día de mayor número de comentarios».
  /* @__PURE__ */ re(`${B}(?:d[ií]as?|jornadas?|fecha)\\s+(?:de|con)\\s+(?:el\\s+|la\\s+)?(?:m[aá]s|mayor|menos|menor)\\s+(?:n[uú]mero\\s+de\\s+|cantidad\\s+de\\s+)?(?:${CONV_NOUN}|volumen|actividad|conversaci[oó]n|movimiento)${E}`),
  // «el día más activo», «la jornada menos movida».
  /* @__PURE__ */ re(`${B}(?:d[ií]as?|jornadas?)\\s+(?:m[aá]s|menos)\\s+(?:activ[oa]s?|movid[oa]s?|tranquil[oa]s?|callad[oa]s?|silencios[oa]s?|concurrid[oa]s?)${E}`),
  // «el más activo de la semana».
  /* @__PURE__ */ re(`${B}(?:el|la|los|las)\\s+(?:m[aá]s|menos)\\s+(?:activ[oa]s?|movid[oa]s?|tranquil[oa]s?|callad[oa]s?|silencios[oa]s?)\\s+de\\s+(?:la\\s+semana|el\\s+periodo|los\\s+siete\\s+d[ií]as)${E}`),
  // «la mayor actividad de la semana», «el menor volumen del periodo».
  /* @__PURE__ */ re(`${B}(?:la|el)\\s+(?:mayor|menor|m[aá]xim[oa]|m[ií]nim[oa])\\s+(?:actividad|volumen|conversaci[oó]n|movimiento|n[uú]mero\\s+de\\s+(?:${CONV_NOUN})|cantidad\\s+de\\s+(?:${CONV_NOUN}))\\s+(?:de|del|en)\\s+(?:la\\s+semana|el\\s+periodo|el\\s+d[ií]a|los\\s+siete\\s+d[ií]as|el\\s+mes|semana|periodo|d[ií]a)${E}`),
  // «día pico», «el pico de la semana», «pico de menciones».
  /* @__PURE__ */ re(`${B}d[ií]as?\\s+pico${E}`),
  /* @__PURE__ */ re(`${B}picos?\\s+de\\s+(?:la\\s+semana|el\\s+periodo|${CONV_NOUN}|actividad|conversaci[oó]n|volumen)${E}`),
];

const COMPARE_RES: readonly RegExp[] = [
  // «más menciones que el jueves», «menos comentarios que la semana previa».
  /* @__PURE__ */ re(`${B}(?:m[aá]s|menos|mayor|menor)\\s+(?:n[uú]mero\\s+de\\s+|cantidad\\s+de\\s+)?(?:${CONV_NOUN}|${SENT_ADJ}|actividad|conversaci[oó]n|volumen)\\s+(?:\\p{L}+\\s+)?que${E}`),
  // «el doble de menciones», «la mitad de la conversación», «el triple de comentarios».
  /* @__PURE__ */ re(`${B}(?:el\\s+doble|el\\s+triple|la\\s+mitad|un\\s+tercio|una\\s+cuarta\\s+parte|dos\\s+tercios)\\s+de\\s+(?:las\\s+|los\\s+|la\\s+|el\\s+)?(?:${CONV_NOUN}|${SENT_ADJ}|conversaci[oó]n|actividad|volumen)${E}`),
  // «la mayor parte de las menciones», «la mayoría de la conversación» (las de negatividad las ve `body-check`).
  /* @__PURE__ */ re(`${B}(?:la\\s+mayor\\s+parte|la\\s+mayor[ií]a|el\\s+grueso|buena\\s+parte|gran\\s+parte|casi\\s+tod[oa]s?)\\s+de\\s+(?:las\\s+|los\\s+|la\\s+|el\\s+)?(?:${CONV_NOUN}|conversaci[oó]n|actividad|volumen)${E}`),
  // «N veces más menciones».
  /* @__PURE__ */ re(`${B}veces\\s+(?:m[aá]s|menos)\\s+(?:${CONV_NOUN})${E}`),
];

// ------------------------------------------------------------------ volumen

/** «volumen de ventas», «volumen de carga»: es de la fuente, no de la conversación. */
const VOLUME_RE = /* @__PURE__ */ re(`${B}vol[uú]men(?:es)?${E}(\\s+de(?:l)?\\s+(?:la\\s+|las\\s+|los\\s+|el\\s+)?(\\p{L}+))?`);
const VOLUME_OF_CONVERSATION_RE = /^(menci|comentari|publicaci|nota|reacci|interacci|conversaci|actividad|cr[ií]tica|negativ|positiv|d[ií]a|semana|periodo|jornada|cobertura)/iu;

function volumeQuotes(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(VOLUME_RE)) {
    const noun = m[2];
    if (noun && !VOLUME_OF_CONVERSATION_RE.test(noun)) continue;
    out.push(m[0].trim());
  }
  return out;
}

// ------------------------------------------------------------------ porcentajes

const PERCENT_RE = /* @__PURE__ */ re(`(${NUM})\\s?(?:%|por\\s+ciento${E})`);
const PERCENT_WORD_RE = /* @__PURE__ */ re(`${B}(${NUM_WORD})\\s+por\\s+ciento${E}`);

const WORD_VALUES: Record<string, number> = {
  uno: 1, un: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10,
  once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19,
  veinte: 20, veintiun: 21, veintiuno: 21, veintiuna: 21, veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25,
  veintiseis: 26, veintisiete: 27, veintiocho: 28, veintinueve: 29,
  treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90,
  cien: 100, ciento: 100, doscientos: 200, doscientas: 200, trescientos: 300, trescientas: 300, cuatrocientos: 400, cuatrocientas: 400,
  quinientos: 500, quinientas: 500, seiscientos: 600, seiscientas: 600, setecientos: 700, setecientas: 700,
  ochocientos: 800, ochocientas: 800, novecientos: 900, novecientas: 900, mil: 1000,
};
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const ANY_NUM_WORD_RE = /* @__PURE__ */ re(`${B}(?:un[oa]?|${NUM_WORD_LIST})${NUM_WORD_TAIL}${E}`);

/** «treinta y dos» → 32; «trece» → 13. `null` si no es un número en palabras conocido. */
function wordToNumber(phrase: string): number | null {
  const parts = fold(phrase).split(/\s+y\s+|\s+/).filter(Boolean);
  let total = 0;
  for (const p of parts) {
    const v = WORD_VALUES[p];
    if (v === undefined) return null;
    total += v;
  }
  return parts.length ? total : null;
}

/**
 * Números escritos en palabras, como dígitos («trece medidas» → «13»). Sirve
 * para que una muestra que dice «trece» permita «13» en el texto.
 */
export function numberWordsAsDigits(text: string): string[] {
  const out = new Set<string>();
  for (const m of (text ?? '').matchAll(ANY_NUM_WORD_RE)) {
    const n = wordToNumber(m[0]);
    if (n !== null) out.add(String(n));
  }
  return Array.from(out);
}

const normNum = (raw: string) => raw.replace(/[.,]+$/, '');

/** Porcentajes de un texto, como número: «30%», «30 por ciento» y «treinta por ciento» → «30». */
export function percentTokens(text: string): string[] {
  const out = new Set<string>();
  for (const m of (text ?? '').matchAll(PERCENT_RE)) {
    const n = normNum(m[1]);
    if (n) { out.add(n); out.add(n.replace(/,/g, '')); out.add(n.replace(',', '.')); }
  }
  for (const m of (text ?? '').matchAll(PERCENT_WORD_RE)) {
    const n = wordToNumber(m[1]);
    if (n !== null) out.add(String(n));
  }
  return Array.from(out);
}

function percentQuotes(text: string, samplePercents?: ReadonlySet<string>): string[] {
  const inSamples = (n: string) => !!samplePercents && (samplePercents.has(n) || samplePercents.has(n.replace(/,/g, '')) || samplePercents.has(n.replace(',', '.')));
  const out: string[] = [];
  for (const m of text.matchAll(PERCENT_RE)) {
    if (!inSamples(normNum(m[1]))) out.push(m[0].trim());
  }
  for (const m of text.matchAll(PERCENT_WORD_RE)) {
    const n = wordToNumber(m[1]);
    if (n === null || !inSamples(String(n))) out.push(m[0].trim());
  }
  return out;
}

// ------------------------------------------------------------------ variaciones (sube / baja)

/**
 * Lo que el correo mide: de esto no se dice en la prosa que sube o que baja.
 * Quedan fuera a propósito las palabras que también son del hecho que se
 * cuenta: «la actividad económica creció», «aumentó la cobertura del plan»,
 * «las querellas aumentaron», «los casos positivos subieron».
 */
const METRIC_SUBJECT = `volumen|menciones|comentarios|publicaciones|interacciones|reacciones|conversaci[oó]n|negatividad|las\\s+negativas|las\\s+positivas|las\\s+neutrales|sentimiento(?:\\s+neto)?|tono|riesgo\\s+de\\s+crisis|polarizaci[oó]n|salud\\s+de\\s+marca|cr[ií]ticas|NSS`;
const SUBJECT_RE = /* @__PURE__ */ re(`${B}(?:${METRIC_SUBJECT})${E}`);
const DIRECTION_VERB_RE = /* @__PURE__ */ re(`${B}(?:sub(?:e|en|i[oó]|ieron|ía|ían)|baj(?:a|an|ó|aron|aba|aban)|aument(?:a|an|ó|aron|aba|aban)|ca(?:e|en|y[oó]|yeron|ía|ían)|creci(?:[oó]|eron)|crec(?:e|en|ía|ían)|disminu(?:ye|yen|y[oó]|yeron|ía|ían)|se\\s+redu(?:ce|cen|jo|jeron)|descend(?:i[oó]|ieron|ía|ían)|desciende[n]?|se\\s+duplic(?:[oó]|aron|a|an)|se\\s+triplic(?:[oó]|aron|a|an)|repunt(?:a|an|ó|aron)|se\\s+dispar(?:a|an|ó|aron)|se\\s+desplom(?:a|an|ó|aron)|merm(?:a|an|ó|aron))${E}`);
/** «un aumento de las menciones», «una caída del volumen», «el repunte de la negatividad». */
const DIRECTION_NOUN_RE = /* @__PURE__ */ re(`${B}(?:aumento|alza|incremento|repunte|subida|crecimiento|baja|bajada|ca[ií]da|descenso|reducci[oó]n|disminuci[oó]n|merma|desplome)\\s+(?:de|del|en|en\\s+el|en\\s+la|en\\s+las|en\\s+los)\\s+(?:la\\s+|las\\s+|el\\s+|los\\s+)?(?:n[uú]mero\\s+de\\s+)?(?:${METRIC_SUBJECT})${E}`);
/** «una baja participación», «de baja intensidad»: adjetivo, no verbo. */
const ADJ_BEFORE_RE = /(?:^|\s)(?:de|una|con|muy|tan|m[aá]s|en|a\s+la|la)\s*$/iu;
const CLAUSE_BREAKS = [';', ':', ',', '—', '(', ')'];

/**
 * Verbo de dirección pegado a algo que el correo mide («las menciones
 * bajaron», «subió la negatividad»). El sujeto tiene que estar en la misma
 * cláusula y a tres palabras o menos: «El gobierno aumentó el salario mínimo y
 * las críticas vinieron de los comerciantes» no es una variación de las críticas.
 */
function directionQuotes(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(DIRECTION_NOUN_RE)) out.push(m[0].trim());
  for (const m of text.matchAll(DIRECTION_VERB_RE)) {
    const verb = m[0];
    const at = m.index ?? 0;
    if (/^baj(a|an)$/iu.test(verb) && ADJ_BEFORE_RE.test(text.slice(0, at))) continue;
    const clauseStart = Math.max(...CLAUSE_BREAKS.map((c) => text.lastIndexOf(c, at))) + 1;
    const ends = CLAUSE_BREAKS.map((c) => text.indexOf(c, at)).filter((i) => i >= 0);
    const clauseEnd = ends.length ? Math.min(...ends) : text.length;
    const clause = text.slice(clauseStart, clauseEnd);
    const vAt = at - clauseStart;
    for (const s of clause.matchAll(SUBJECT_RE)) {
      const sAt = s.index ?? 0;
      const before = sAt < vAt;
      const between = before ? clause.slice(sAt + s[0].length, vAt) : clause.slice(vAt + verb.length, sAt);
      const words = between.trim().split(/\s+/).filter(Boolean);
      // Una conjunción en medio es otra oración; un posesivo dice que las críticas son de alguien («aumentó sus críticas»).
      if (words.length > 3 || words.some((w) => /^(y|e|o|pero|que|mientras|su|sus)$/iu.test(w))) continue;
      out.push((before ? clause.slice(sAt, vAt + verb.length) : clause.slice(vAt, sAt + s[0].length)).trim());
      break;
    }
  }
  return out;
}

// ------------------------------------------------------------------ la conversación como sujeto

/**
 * «El anuncio dominó la conversación», «las menciones giraron en torno al
 * PAN», «la semana estuvo marcada por el debate»: no traen cifra, pero dicen
 * cuánto pesó algo en la conversación en vez de contar el hecho. Es la misma
 * regla de cifras («tampoco dice que algo dominó, concentró o acaparó la
 * conversación»), como AVISO: va al corrector y la oración no se quita, porque
 * suele traer además el hecho.
 */
const CONVERSATION = '(?:la\\s+conversaci[oó]n|las\\s+menciones|los\\s+comentarios|las\\s+publicaciones|la\\s+cobertura|la\\s+semana|el\\s+d[ií]a|la\\s+jornada|el\\s+periodo|la\\s+agenda|la\\s+atenci[oó]n)';
const FRAMING_RES: readonly RegExp[] = [
  // «dominó la conversación», «acaparó las menciones», «marcó la semana».
  /* @__PURE__ */ re(`${B}(?:domin(?:a|an|ó|aron)|concentr(?:a|an|ó|aron)|acapar(?:a|an|ó|aron)|monopoliz(?:a|an|ó|aron)|marc(?:ó|aron)|lider(?:a|an|ó|aron)|protagoniz(?:a|an|ó|aron))\\s+${CONVERSATION}${E}`),
  // «las menciones giraron en torno a», «la conversación se centró en», «la semana estuvo marcada por».
  /* @__PURE__ */ re(`${B}${CONVERSATION}(?:\\s+\\p{L}+){0,4}?\\s+(?:gir(?:a|an|ó|aron)\\s+(?:casi\\s+)?(?:por\\s+completo\\s+)?en\\s+torno|se\\s+centr(?:a|an|ó|aron)|se\\s+concentr(?:a|an|ó|aron)|estuv(?:o|ieron)\\s+(?:marcad|dominad|centrad)[oa]s?)${E}`),
  // «el centro de la conversación», «lo más comentado».
  /* @__PURE__ */ re(`${B}(?:centro\\s+de\\s+${CONVERSATION}|lo\\s+m[aá]s\\s+(?:comentado|mencionado|discutido))${E}`),
];

/** Frases que hablan del peso de algo en la conversación (vacío si no hay). */
export function findConversationFraming(text: string): string[] {
  const t = prose(text);
  if (!t) return [];
  const out: string[] = [];
  for (const r of FRAMING_RES) for (const m of t.matchAll(r)) out.push(m[0].trim());
  return Array.from(new Set(out));
}

// ------------------------------------------------------------------ API

export interface ProseFigureOptions {
  /** Porcentajes que constan en el texto de las muestras: son del hecho y no se marcan. */
  samplePercents?: ReadonlySet<string>;
}

/** Sin HTML ni citas: lo que va entre comillas es de la fuente, no prosa del redactor. */
function prose(text: string): string {
  return (text ?? '')
    .replace(/<[^>]+>/g, '')
    .normalize('NFC')
    .replace(/«[^»]*»/g, ' ')
    .replace(/“[^”]*”/g, ' ')
    .replace(/"[^"]*"/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Solo conteos de menciones y porcentajes escritos con todas sus letras («642
 * menciones», «37 %»), sin las comparaciones ni las variaciones. Lo usa la
 * comparación del semanal, que puede llevar UNA cifra por ítem: aquí se
 * cuentan las que el redactor escribió sin marcador.
 */
export function findCountFigures(text: string, opts: ProseFigureOptions = {}): string[] {
  const t = prose(text);
  if (!t) return [];
  const out: string[] = [];
  for (const r of COUNT_RES) for (const m of t.matchAll(r)) out.push(m[0].trim());
  out.push(...percentQuotes(t, opts.samplePercents));
  return Array.from(new Set(out));
}

/**
 * Conteos y volumetría que aparecen en un texto. Devuelve las citas (vacío si
 * el texto está limpio). Los marcadores `{{id}}` los cuenta quien llama: aquí
 * un marcador vale como una cifra («{{day_total}} menciones» se marca).
 */
export function findProseFigures(text: string, opts: ProseFigureOptions = {}): string[] {
  const t = prose(text).replace(/\{\{[^{}]*\}\}/g, '0');
  if (!t) return [];
  const out: string[] = [];
  for (const r of [...COUNT_RES, ...DAY_RANK_RES, ...COMPARE_RES]) for (const m of t.matchAll(r)) out.push(m[0].trim());
  out.push(...percentQuotes(t, opts.samplePercents), ...volumeQuotes(t), ...directionQuotes(t));
  return Array.from(new Set(out));
}
