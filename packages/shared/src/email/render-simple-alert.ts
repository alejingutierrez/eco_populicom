/**
 * Template HTML de ALERTA simple — compartido por las alertas de reglas
 * (eco-alerts: proporción negativa / palabra clave / pico de volumen) y las
 * alertas de umbral de métrica (eco-metrics-calculator).
 *
 * Cromo «Primera plana» (dic 2026): EL TITULAR ES EL HECHO y el nombre de la
 * regla pasa a ser un dato (va en el antetítulo y entre los atributos).
 *
 *  - Regla sobre una mención: el titular es el resumen de la mención
 *    (`summary`). Si es largo, el titular es su primera oración y el resto va
 *    de bajada; si tampoco cabe (o no hay resumen), vuelve a ser el nombre de
 *    la regla. Debajo, la mención que disparó la alerta como cita (con su
 *    miniatura si trae) y los atributos en dos columnas.
 *  - Métrica sobre umbral: titular con la cifra («El indicador de crisis llegó
 *    a 47% y cruzó el umbral de 40%»), franja de cifras y un medidor con la
 *    marca del umbral.
 *  - Regla sin mención (pico de volumen): el hecho es la cifra; va en el
 *    titular y en la franja.
 *
 * La alerta de CRISIS editorial tiene su propio template (render-crisis-alert).
 * Identidad: asunto "[Alerta] …" y estado ámbar en la franja de edición (algo
 * cruzó un umbral).
 */

import { esc } from './chrome';
import {
  FRONT as F,
  RADAR_BRAND,
  frontDeck,
  frontDocument,
  frontFigures,
  frontHeadline,
  frontKicker,
  frontPairs,
  frontProse,
  frontSectionHead,
  frontSwatch,
  type FrontFigure,
  type FrontPair,
} from './frontpage';
import { frontAction, frontAgency, frontFlow, frontGauge, frontInline, frontMentionQuote, frontRuled, frontUnquote, type FrontBlock } from './frontpage-kit';

export interface SimpleAlertRenderData {
  agencyName: string;
  agencyShortName: string;
  /** Nombre de la regla configurada que disparó la alerta. */
  ruleName: string;
  /** Momento de detección, ej. "lun 7 jul · 6:04 a.m. AST". */
  detectedAtLabel: string;
  /** Qué disparó la alerta: una regla por mención/volumen o una métrica. Default 'rule'. */
  variant?: 'rule' | 'metric';
  /**
   * Por qué saltó la alerta, en lenguaje claro. HTML inline permitido. Va de
   * bajada; si dice lo mismo que el titular, no se repite.
   */
  leadHtml: string;
  /**
   * Resumen del hecho de la mención que disparó la alerta (el `nlp_summary`),
   * en texto plano. Es el TITULAR del correo cuando existe y cabe (hasta 140
   * caracteres). Más largo: el titular es su primera oración y el resto va de
   * bajada; si esa oración tampoco cabe, el titular es el nombre de la regla
   * y el resumen entero va de bajada.
   */
  summary?: string | null;
  /**
   * Alerta de métrica: los datos del cruce, para armar el titular. Opcional:
   * sin él se leen de `facts` por sus rótulos de siempre («Métrica», «Valor
   * actual», «Umbral configurado»).
   */
  metric?: {
    /** Clave de la métrica de la regla: crisis, bhi, polarization, engagement_velocity, volume_anomaly. */
    key?: string | null;
    /** Nombre visible, si la clave no es una de las conocidas. */
    label?: string | null;
    /** Valor en el formato del dashboard ("47%", "4.2 / 10"). */
    valueLabel: string;
    /** Umbral en el mismo formato, sin el comparador ("40%"). */
    thresholdLabel: string;
    /** `gte`: avisa al llegar o pasar el umbral; `lte`: al bajar a él. Default `gte`. */
    comparator?: 'gte' | 'lte';
  } | null;
  /**
   * Datos clave como filas etiqueta → valor. Los valores numéricos van en el
   * formato del dashboard ("59%", "5.9 / 10") — nunca niveles verbales.
   * `tone` resalta el valor cuando el color ES el dato (el sentimiento, el
   * valor que cruzó). `color` es legado (hex del cromo viejo): se lee como
   * `tone: 'neg'`.
   */
  facts: Array<{
    label: string;
    value: string;
    tone?: 'neg' | 'warn' | 'pos';
    /** Muestra un cuadro del color del tono antes del valor (sentimiento). */
    swatch?: boolean;
    /**
     * Es una cifra (valor, umbral, ventana, día). En una alerta de métrica o
     * de volumen, estas van arriba, en la franja de cifras.
     */
    mono?: boolean;
    color?: string;
  }>;
  /**
   * Medidor del valor contra el umbral, para métricas con escala acotada
   * (crisis 0–100 %, salud de marca 1–10, polarización 0–100). `fraction` y
   * `thresholdFraction` en 0–1 sobre esa escala.
   */
  gauge?: {
    valueLabel: string;
    caption: string;
    fraction: number;
    thresholdFraction: number;
    scaleStart: string;
    scaleEnd: string;
    thresholdLabel: string;
  } | null;
  /** Mención que detonó la alerta (solo alertas de regla por mención). */
  mention?: {
    /** Medio o cuenta ("Radio Isla", "elnuevodia.com"). */
    sourceLabel: string;
    /** Red o tipo de fuente ("Instagram", "Noticias"). Opcional. */
    networkLabel?: string | null;
    title: string | null;
    snippet: string;
    url: string | null;
    /** "7 jul, 9:38 a.m." (opcional). */
    publishedAtLabel?: string | null;
    /** Imagen adjunta del post o foto de la nota (opcional). */
    imageUrl?: string | null;
  } | null;
  /** Deeplink al dashboard (opcional — se omite la acción si falta). */
  dashboardUrl?: string | null;
}

// ------------------------------------------------------------
// Texto
// ------------------------------------------------------------

/** Largo máximo de un resumen para ser titular; más largo, va de bajada. */
const HEADLINE_MAX = 140;
/** Marca que escribe el processor cuando el análisis de la mención falló: no es un resumen. */
const NLP_ERROR = /^error en an[aá]lisis/i;

const ENTITY: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };

/** HTML en línea → texto plano en una línea. */
function plainText(s: string | null | undefined): string {
  return (s ?? '')
    .replace(/<[^>]+>/g, '')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITY[m])
    .replace(/\s+/g, ' ')
    .trim();
}

/** Texto para titular: plano, sin el punto final. La marca de error del análisis cuenta como vacío. */
function headlineText(s: string | null | undefined): string {
  let t = plainText(s);
  if (NLP_ERROR.test(t)) return '';
  if (t.endsWith('.') && !t.endsWith('..')) t = t.slice(0, -1).trim();
  return t;
}

const sameText = (a: string, b: string) => a.toLocaleLowerCase('es') === b.toLocaleLowerCase('es');
/** Una sola oración: sin un punto seguido de mayúscula por dentro. */
const isOneSentence = (t: string) => !/[.!?…]\s+[\p{Lu}¿¡«"“]/u.test(t);

/** Abreviaturas tras las que un punto no cierra la oración («Lcdo. Pérez», «EE.UU.»). */
const ABBREVIATIONS = new Set([
  'sr', 'sra', 'srta', 'dr', 'dra', 'lcdo', 'lcda', 'lic', 'ing', 'hon', 'prof', 'rev', 'gral', 'cnel', 'tte',
  'sen', 'rep', 'gob', 'alc', 'núm', 'num', 'art', 'etc', 'ee', 'uu', 'vs', 'depto', 'dpto', 'pág', 'aprox',
]);

/**
 * Parte un resumen en su primera oración y el resto. Es conservador a
 * propósito, porque la primera oración va de titular: solo corta ante una
 * mayúscula, nunca tras una inicial («Christian W. Torres», «a.m.») ni tras
 * una abreviatura, y nunca deja un arranque de menos de 25 caracteres. Sin un
 * corte seguro devuelve null.
 */
function splitFirstSentence(text: string): { first: string; rest: string } | null {
  const boundary = /[.!?…]["»”)]?\s+(?=[\p{Lu}¿¡«"“])/gu;
  let m: RegExpExecArray | null;
  while ((m = boundary.exec(text)) !== null) {
    const first = text.slice(0, m.index + m[0].trimEnd().length).trim();
    const lastWord = (first.replace(/[.!?…"»”)]+$/, '').match(/([\p{L}\d]+)$/u) ?? [])[1] ?? '';
    const abbreviation = text[m.index] === '.' && (/^\p{L}$/u.test(lastWord) || ABBREVIATIONS.has(lastWord.toLocaleLowerCase('es')));
    const rest = text.slice(m.index + m[0].length).trim();
    if (first.length >= 25 && !abbreviation && rest) return { first, rest };
  }
  return null;
}

// ------------------------------------------------------------
// Métrica sobre umbral: el titular con la cifra
// ------------------------------------------------------------

const METRIC_ES: Record<string, { subject: string; label: string }> = {
  crisis: { subject: 'El indicador de crisis', label: 'Indicador de crisis' },
  bhi: { subject: 'La salud de marca', label: 'Salud de marca' },
  polarization: { subject: 'La polarización', label: 'Polarización' },
  engagement_velocity: { subject: 'La velocidad de interacción', label: 'Velocidad de interacción' },
  volume_anomaly: { subject: 'La anomalía de volumen', label: 'Anomalía de volumen' },
};

/** Rótulos con que los lambdas han nombrado cada métrica → su clave. */
const METRIC_KEY_BY_LABEL: Record<string, string> = {
  'crisis score': 'crisis',
  'riesgo de crisis': 'crisis',
  'indicador de crisis': 'crisis',
  'brand health index': 'bhi',
  'salud de marca': 'bhi',
  'índice de polarización': 'polarization',
  'polarización': 'polarization',
  'velocidad de engagement': 'engagement_velocity',
  'velocidad de interacción': 'engagement_velocity',
  'pico inusual de volumen': 'volume_anomaly',
  'anomalía de volumen': 'volume_anomaly',
};

const metricKeyOf = (label: string) => METRIC_KEY_BY_LABEL[label.trim().toLocaleLowerCase('es')] ?? '';

/** Primer número de un valor formateado ("47%", "4.2 / 10", "+2.7", "−3"). */
function leadingNumber(s: string): number | null {
  const m = s.replace(/−/g, '-').match(/[-+]?\d+(?:[.,]\d+)?/);
  return m ? Number(m[0].replace(',', '.')) : null;
}

/** Los datos del cruce: de `metric` si viene; si no, de `facts` y del medidor. */
function metricCrossing(data: SimpleAlertRenderData): { subject: string; value: string; threshold: string; comparator: 'gte' | 'lte' } | null {
  const fact = (label: string) => data.facts.find((f) => f.label.trim().toLocaleLowerCase('es') === label)?.value.trim() ?? '';
  const m = data.metric;
  const rawLabel = (m?.label ?? fact('métrica')).trim();
  const key = (m?.key ?? '').trim() || metricKeyOf(rawLabel);
  const value = (m?.valueLabel ?? (fact('valor actual') || data.gauge?.valueLabel || '')).trim();
  const thresholdRaw = (m?.thresholdLabel ?? fact('umbral configurado')).trim();
  const threshold = thresholdRaw.replace(/^[≥≤<>=]+\s*/, '');
  const subject = METRIC_ES[key]?.subject ?? (rawLabel ? `La métrica ${rawLabel}` : '');
  if (!subject || !value || !threshold) return null;
  return { subject, value, threshold, comparator: m?.comparator ?? (thresholdRaw.startsWith('≤') ? 'lte' : 'gte') };
}

/**
 * «El indicador de crisis llegó a 47% y cruzó el umbral de 40%». Si el valor
 * no cruza (un envío de prueba forzado), lo dice tal cual en vez de afirmar
 * un cruce que no ocurrió.
 */
function metricHeadline(c: NonNullable<ReturnType<typeof metricCrossing>>): string {
  const v = leadingNumber(c.value);
  const t = leadingNumber(c.threshold);
  const lte = c.comparator === 'lte';
  const crossed = v == null || t == null ? true : lte ? v <= t : v >= t;
  // Espacios duros dentro de la cifra: «4.2 / 10» no se parte entre dos líneas del titular.
  const value = c.value.replace(/ /g, '\u00A0');
  const threshold = c.threshold.replace(/ /g, '\u00A0');
  if (!crossed) return `${c.subject} está en ${value}, ${lte ? 'sobre' : 'bajo'} el umbral de ${threshold}`;
  if (c.value === c.threshold) return `${c.subject} ${lte ? 'bajó' : 'llegó'} al umbral de ${threshold}`;
  return `${c.subject} ${lte ? 'bajó' : 'llegó'} a ${value} y cruzó el umbral de ${threshold}`;
}

// ------------------------------------------------------------
// Titular y bajada
// ------------------------------------------------------------

interface AlertLead {
  headline: string;
  /** El titular cuenta el hecho (no es el nombre de la regla). */
  factual: boolean;
  /** Bajada, en HTML en línea ya saneado. */
  deckHtml: string;
  /** Párrafo extra bajo la bajada (por qué saltó la regla), cuando la bajada ya es el resumen. */
  extraHtml: string;
}

function alertLead(data: SimpleAlertRenderData): AlertLead {
  const leadPlain = headlineText(data.leadHtml);
  const leadHtml = leadPlain ? frontInline((data.leadHtml ?? '').trim()) : '';

  if ((data.variant ?? 'rule') === 'metric') {
    const crossing = metricCrossing(data);
    // El texto del lambda dice lo mismo que el titular armado con la cifra: no se repite.
    if (crossing) return { headline: metricHeadline(crossing), factual: true, deckHtml: '', extraHtml: '' };
    return { headline: data.ruleName, factual: false, deckHtml: leadHtml, extraHtml: '' };
  }

  const summary = headlineText(data.summary);
  const why = summary && sameText(leadPlain, summary) ? '' : leadHtml;
  if (summary && summary.length <= HEADLINE_MAX) {
    // El hecho es el titular; la bajada dice por qué saltó la regla, si es otra cosa.
    return { headline: summary, factual: true, deckHtml: why, extraHtml: '' };
  }
  if (summary) {
    // Resumen largo. Si abre con una oración que cabe, esa es el titular y el
    // resto va de bajada; si no, el titular vuelve a ser la regla y el
    // resumen entero va de bajada.
    const whole = plainText(data.summary);
    const parts = splitFirstSentence(whole);
    const first = parts ? headlineText(parts.first) : '';
    if (parts && first && first.length <= HEADLINE_MAX) {
      return { headline: first, factual: true, deckHtml: esc(parts.rest), extraHtml: why };
    }
    return { headline: data.ruleName, factual: false, deckHtml: esc(whole), extraHtml: why };
  }
  if (!data.mention && leadPlain && leadPlain.length <= HEADLINE_MAX && isOneSentence(leadPlain)) {
    // Sin mención (pico de volumen): el hecho es la cifra y ya viene en una oración.
    return { headline: leadPlain, factual: true, deckHtml: '', extraHtml: '' };
  }
  return { headline: data.ruleName, factual: false, deckHtml: leadHtml, extraHtml: '' };
}

/** El titular del correo: el hecho cuando se puede armar; si no, el nombre de la regla. */
export function simpleAlertHeadline(data: SimpleAlertRenderData): string {
  return alertLead(data).headline;
}

// ------------------------------------------------------------
// Bloques
// ------------------------------------------------------------

type Fact = SimpleAlertRenderData['facts'][number];

function factTone(f: Fact): { swatch: string; text: string; figure: string } | null {
  const tone = f.tone ?? (f.color ? 'neg' : undefined);
  if (tone === 'neg') return { swatch: F.neg, text: F.negText, figure: F.neg };
  if (tone === 'warn') return { swatch: F.warn, text: F.warnText, figure: F.warn };
  if (tone === 'pos') return { swatch: F.pos, text: F.posText, figure: F.pos };
  return null;
}

/** En redes el título suele ser el inicio del mismo texto; si lo repite, se omite. */
function distinctTitle(title: string | null | undefined, snippet: string): string {
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  const t = (title ?? '').trim();
  if (!t) return '';
  return norm(snippet).startsWith(norm(t).replace(/…$/, '').slice(0, 60)) ? '' : t;
}

/** «La mención que disparó la alerta»: el texto como cita, quién y dónde, y el enlace. */
function mentionBlock(m: NonNullable<SimpleAlertRenderData['mention']>): FrontBlock | null {
  const snippet = frontUnquote(m.snippet);
  const title = distinctTitle(m.title, snippet);
  if (!snippet && !title) return null;
  const textHtml = [
    title ? `<strong style="color:${F.ink};">${esc(title)}</strong>` : '',
    snippet ? `«${esc(snippet)}»` : '',
  ].filter(Boolean).join('<br>');
  const source = (m.sourceLabel ?? '').trim();
  const network = (m.networkLabel ?? '').trim();
  const sourceHtml = [
    source ? `<strong style="color:${F.ink};">${esc(source)}</strong>` : '',
    // La red solo si añade algo al nombre de la fuente («Facebook · Facebook» sobra).
    network && !source.toLocaleLowerCase('es').includes(network.toLocaleLowerCase('es')) ? esc(network) : '',
    m.publishedAtLabel ? esc(m.publishedAtLabel) : '',
  ].filter(Boolean).join(' · ');
  return {
    html: `${frontSectionHead('La mención que disparó la alerta')}
              <div style="margin-top:12px;">${frontMentionQuote({ textHtml, sourceHtml, url: m.url, linkLabel: 'Ver la mención original', imageUrl: m.imageUrl })}</div>`,
    gap: 26,
  };
}

/** Franja de cifras (valor, umbral, ventana o día) y, si la métrica tiene escala, el medidor. */
function figuresBlock(data: SimpleAlertRenderData, figures: Fact[]): FrontBlock | null {
  const cells: FrontFigure[] = figures.map((f) => ({ label: f.label, value: f.value, valueColor: factTone(f)?.figure }));
  const g = data.gauge;
  const gauge = g
    ? frontGauge(g, {
        color: F.warn,
        alt: `${g.caption}: ${g.valueLabel} en una escala de ${g.scaleStart} a ${g.scaleEnd}; ${g.thresholdLabel}`,
      })
    : '';
  if (!cells.length && !gauge) return null;
  const strip = frontFigures(cells, { size: 32 });
  return {
    html: frontRuled(`${strip}${gauge ? `
                    <div style="margin-top:${strip ? 18 : 2}px;">${gauge}</div>` : ''}`),
    gap: 22,
  };
}

/**
 * Atributos de la alerta en dos columnas; la regla, al final, como un dato
 * más (salvo que ya sea el titular: ahí repetirla sobra).
 */
function attributesBlock(data: SimpleAlertRenderData, facts: Fact[], withRule: boolean): FrontBlock {
  const rows: FrontPair[] = facts.map((f) => {
    const tone = factTone(f);
    // «Métrica: Crisis Score» → el nombre del indicador en español.
    const isMetricName = f.label.trim().toLocaleLowerCase('es') === 'métrica';
    const value = (isMetricName && METRIC_ES[(data.metric?.key ?? '').trim() || metricKeyOf(f.value)]?.label) || f.value;
    return {
      label: f.label,
      valueHtml: f.swatch && tone
        ? `${frontSwatch(tone.swatch)}${esc(value)}`
        : tone
          ? `<span style="color:${tone.text};">${esc(value)}</span>`
          : esc(value),
    };
  });
  if (withRule) rows.push({ label: 'Regla', valueHtml: esc(data.ruleName) });
  return { html: frontPairs(rows, { columns: 2 }), gap: 22 };
}

// ------------------------------------------------------------
// Render principal
// ------------------------------------------------------------

export function renderSimpleAlertHtml(data: SimpleAlertRenderData): string {
  const variant = data.variant ?? 'rule';
  const lead = alertLead(data);
  const mention = variant === 'rule' && data.mention ? mentionBlock(data.mention) : null;

  // Con una mención, el hecho es la mención y las cifras son atributos. Sin
  // ella (métrica o volumen), las cifras son la noticia: van arriba, en franja.
  const figures = mention ? [] : data.facts.filter((f) => f.mono).slice(0, 4);
  const attributes = data.facts.filter((f) => !figures.includes(f));

  const kicker = lead.factual ? `Alerta · ${data.ruleName}` : variant === 'metric' ? 'Alerta de métrica' : 'Alerta de regla';
  const contentRows = frontFlow([
    {
      html: `${frontKicker(kicker)}
              ${frontHeadline(lead.headline, { size: 36 })}
              ${frontDeck(lead.deckHtml)}`,
      gap: 26,
    },
    { html: frontProse(lead.extraHtml, { size: 15.5 }), gap: 14 },
    figuresBlock(data, figures),
    mention,
    attributesBlock(data, attributes, lead.factual),
    data.dashboardUrl ? { html: frontAction(data.dashboardUrl, 'Ver en el dashboard'), gap: 28 } : null,
  ]);

  // Vista previa del inbox: el hecho (el asunto lleva el nombre de la regla).
  const what = lead.factual ? lead.headline : plainText(lead.deckHtml) || `Alerta · ${data.agencyShortName} · ${data.ruleName}`;

  return frontDocument({
    title: `${RADAR_BRAND.full} · Alerta · ${data.agencyShortName} · ${data.ruleName}`,
    preheader: `${what} — detectada ${data.detectedAtLabel}`,
    kind: 'alert',
    state: 'warn',
    agency: frontAgency(data.agencyName),
    dateLabel: data.detectedAtLabel,
    contentRows,
  });
}
