/**
 * Template HTML del RESUMEN SEMANAL de Radar by Citizen Echo.
 *
 * Llega los viernes y compara la semana cerrada (7 días terminando ayer)
 * contra la anterior. Cromo «Primera plana» (dic 2026): se lee como la portada
 * de un diario, con el TITULAR primero y las cifras al final. Orden:
 *
 *   1. Cabecera y franja de edición (Semanal · agencia · semana).
 *   2. Antetítulo «La semana», titular, bajada y foto opcional.
 *   3. El párrafo de la semana y «El contexto».
 *   4. «También esta semana»: los demás hechos, cada uno con su titular.
 *   5. «Atención prioritaria sugerida» (solo si el motor la escribió).
 *   6. Asuntos abiertos: tema, punto abierto y sus líneas de dato.
 *   7. «Qué cambió frente a la semana anterior».
 *   8. «Lo que se dijo en la semana», rotulado por tono.
 *   9. «La semana en cifras»: lecturas, semana contra semana, nivel, ritmo
 *      diario, días pico y tópicos; y «Lo más resonante».
 *
 * La prosa no lleva conteos ni variaciones: eso vive en el bloque 9, con las
 * mismas cifras del dashboard (formatMetric / formatDelta). Los bloques 2 a 8
 * dependen de textos opcionales (`interpretation`, `weeklyHeadline`,
 * `highlights`): si faltan —bundle viejo del lambda, camino legacy, borrador
 * degradado— el bloque no se emite y el correo se lee igual.
 */

import type { DeltaDisplay } from '../format/metrics-display';
import { esc, fmtInt, type EmailMetric } from './chrome';
import type { EditorialText } from './editorial';
import {
  FRONT as F,
  RADAR_BRAND,
  frontAttention,
  frontCountDeltaColor,
  frontDeck,
  frontDelta,
  frontDocument,
  frontFigures,
  frontHeadline,
  frontKicker,
  frontNote,
  frontPhoto,
  frontProse,
  frontSectionHead,
  frontStories,
  frontStrong,
  frontSwatch,
  frontTable,
  frontToneHex,
  type FrontFigure,
  type FrontStory,
} from './frontpage';
import { frontLevelHtml, frontOpenIssuesBlock, frontPeaksHtml, frontSaidBlock } from './frontpage-blocks';
import {
  frontAction,
  frontAgency,
  frontCaption,
  frontChange,
  frontFlow,
  frontLegend,
  frontMentions,
  frontPairedColumns,
  frontSplitStory,
  frontTableM,
  type FrontBlock,
} from './frontpage-kit';
import { interpretationMethodologyNote } from './interpretation-blocks';
import type { OpenIssuesResult } from '../narratives/open-issues';
import type { SustainedLevel } from '../narratives/sustained-level';

export interface SentimentTotalsLite {
  negative: number;
  neutral: number;
  positive: number;
  total: number;
}

export interface WeeklySummaryRenderData {
  agencyName: string;
  agencyShortName: string;
  agencyKicker: string;
  /** "30 jun – 6 jul 2026" — semana cerrada que cubre el correo. */
  weekLabel: string;
  /** "23 – 29 jun 2026" — semana de comparación. */
  prevWeekLabel: string;
  updatedAtLabel: string;

  totals: SentimentTotalsLite;
  prevTotals: SentimentTotalsLite;
  /** Delta % de menciones totales vs semana anterior (formatDelta percent). */
  totalDelta: DeltaDisplay;
  /** Delta % por sentimiento vs semana anterior (formatDelta percent; negativo con invert). */
  sentimentDelta: {
    negative: DeltaDisplay;
    neutral: DeltaDisplay;
    positive: DeltaDisplay;
  };

  /**
   * Indicadores compuestos con delta semanal — mismos valores que el dashboard.
   * Se renderizan 4 tiles (crisis, nss, bhi, polarization — decisión del
   * cliente ago 2026, espejo del recorte del diario). `velocity` y
   * `engagementRate` se aceptan por retro-compatibilidad pero YA NO se
   * muestran: la Velocidad es cambio % de volumen desde jul 2026 y duplicaba
   * el delta que preside "Semana vs semana".
   */
  metrics?: {
    crisis: EmailMetric;
    bhi: EmailMetric;
    nss: EmailMetric;
    polarization?: EmailMetric;
    velocity?: EmailMetric;
    engagementRate?: EmailMetric;
  };

  /**
   * Legado: PNG de QuickChart. Desde el cromo Instrumento (sep 2026) el ritmo
   * diario se dibuja con tablas HTML desde `dailyCompare`; se ignora.
   */
  chartImageUrl?: string;
  /** Volumen diario de esta semana junto al mismo día de la anterior. */
  dailyCompare?: Array<{ label: string; cur: number; prev: number }>;
  /** Foto de la nota más resonante de la semana (opcional). */
  heroImage?: { url: string; alt?: string | null; caption?: string | null } | null;

  /**
   * Titular del cambio central de la semana (LLM). Opcional para que un bundle
   * viejo del lambda siga renderizando sin él (ago 2026).
   */
  weeklyHeadline?: string;
  /** Párrafo ejecutivo de la semana (LLM). HTML inline permitido. */
  weeklySummary: string;
  /** 2–4 highlights "qué cambió esta semana" (LLM). HTML inline permitido. */
  highlights: string[];

  /** Comparación de tópicos: conteo actual vs semana anterior + delta %. */
  topicsCompare: Array<{
    topic: string;
    cur: number;
    prev: number;
    delta: DeltaDisplay;
    /** % de menciones negativas del tópico en la semana actual (0–100). null cuando cur=0. */
    negShare?: number | null;
    /** MET-04: menciones de la semana donde el tópico aparece (principal o secundario). */
    appearsIn?: number;
  }>;

  /**
   * Tópicos que tenían volumen la semana anterior y esta semana no registran
   * (excluye los que ya aparecen en la tabla con cur=0). Línea al pie de Tópicos.
   */
  goneTopics?: Array<{ topic: string; prev: number }>;

  /**
   * Menciones con mayor engagement de la semana (3–5), para aterrizar el
   * reporte en contenido concreto y no solo en categorías.
   */
  topMentions?: Array<{
    sourceLabel: string;
    title: string | null;
    snippet: string;
    url: string | null;
    /** "1,240 interacciones". */
    engagementLabel: string;
    /** "2 jul". */
    publishedAtLabel: string;
    tone: 'negative' | 'neutral' | 'positive';
    /** Miniatura 72×72 opcional (foto del post o de la nota). */
    imageUrl?: string | null;
  }>;

  /** Deeplink al Overview del dashboard — lo usan los 3 CTAs (se omiten si falta). */
  dashboardUrl?: string | null;

  /**
   * Interpretación v1 (WP-7, spec 11.2). Solo lo manda el lambda cuando el
   * correo lleva el texto del motor (`composer_mode = agentic`). Ausente, el
   * correo sale exactamente como siempre (legacy y shadow). Con ella,
   * `highlights` («Qué cambió») trae la comparación contra la semana previa.
   */
  interpretation?: WeeklyInterpretation;
}

export interface WeeklyInterpretation {
  /** Rótulo de la semana en las secciones del texto del motor («26 oct – 1 nov 2026»). */
  windowLabel?: string;
  /** Rótulo de la semana de comparación («19 – 25 oct 2026»). */
  prevWindowLabel?: string;
  /** Viñetas de hechos de la semana: van en «También esta semana», cada una con su titular entre <strong>. */
  weekHighlights?: string[];
  /** 1 o 2 insights por sentimiento sobre la semana. Sin ítems, no hay sección. */
  insights?: { negative: string[]; neutral: string[]; positive: string[] } | null;
  /**
   * Chip de composición: qué parte de las menciones son comentarios de
   * usuarios en publicaciones de redes de la agencia, esta semana y la previa.
   */
  composition?: { weekPct: number; prevWeekPct: number | null } | null;
  /** Nota de metodología al pie del contenido (texto plano). */
  methodologyNote?: string | null;
  /**
   * INT-01: nivel de negatividad a 14 y 28 días (bajo las lecturas y bajo la
   * tabla «Semana vs semana») y asuntos abiertos (sección propia tras el
   * vistazo). Ausentes, el correo no cambia.
   */
  sustainedLevel?: SustainedLevel | null;
  openIssues?: OpenIssuesResult | null;
  /**
   * «Primera plana» (dic 2026): bajada, contexto, atención prioritaria,
   * nombre y punto abierto de cada asunto, y qué pasó en los días pico.
   * Ausente, esos bloques no se emiten.
   */
  editorial?: EditorialText | null;
}

// ------------------------------------------------------------
// Helpers
// ------------------------------------------------------------

type Sentiment = 'negative' | 'neutral' | 'positive';

const SENTIMENTS: Array<{ key: Sentiment; label: string; color: string }> = [
  { key: 'negative', label: 'Negativas', color: F.neg },
  { key: 'neutral', label: 'Neutrales', color: F.neu },
  { key: 'positive', label: 'Positivas', color: F.pos },
];

function share(n: number, total: number): number {
  if (!total) return 0;
  return Math.round((n / total) * 100);
}

const stripTags = (s: string) => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const nonEmpty = (x: string | null | undefined): x is string => Boolean(x && stripTags(x));

/** Viñetas del motor (o del texto legacy) → notas, con su titular si lo traen. */
function toStories(items: string[] | null | undefined): FrontStory[] {
  return (items ?? []).filter(nonEmpty).slice(0, 4).map((h) => {
    const p = frontSplitStory(h);
    return { title: p.title, bodyHtml: p.body };
  });
}

// ------------------------------------------------------------
// Secciones
// ------------------------------------------------------------

/** 2 y 3 · Antetítulo, titular, bajada, foto, párrafo de la semana y contexto. */
function leadBlocks(data: WeeklySummaryRenderData): FrontBlock[] {
  const ed = data.interpretation?.editorial;
  const headline = (data.weeklyHeadline ?? '').trim() || `Semana del ${data.weekLabel}`;
  const summary = nonEmpty(data.weeklySummary) ? data.weeklySummary : '';
  return [
    {
      html: `${frontKicker('La semana')}
              ${frontHeadline(headline)}
              ${frontDeck(ed?.deck)}`,
      gap: 26,
    },
    { html: frontPhoto(data.heroImage ? { ...data.heroImage, alt: data.heroImage.alt ?? headline } : null), gap: 20 },
    {
      html: `${frontProse(summary)}
              ${frontProse(ed?.context, { runIn: 'El contexto.', top: summary ? 12 : 0 })}`,
      gap: 18,
    },
  ];
}

/** 4 · «También esta semana»: los demás hechos. Con titular van de a dos; sin él (texto legacy), en lista. */
function storiesBlock(data: WeeklySummaryRenderData): FrontBlock | null {
  const items = toStories(data.interpretation?.weekHighlights);
  if (!items.length) return null;
  const titled = items.every((x) => x.title);
  return {
    html: `${frontSectionHead(titled ? 'También esta semana' : 'Para resaltar')}
              <div style="margin-top:${titled ? 12 : 0}px;">${frontStories(items, { columns: titled ? 2 : 1 })}</div>`,
    gap: 26,
    tail: titled ? 0 : 14,
  };
}

/** 7 · «Qué cambió frente a la semana anterior»: la comparación, a una columna. */
function changesBlock(data: WeeklySummaryRenderData, rule: 'thin' | 'none'): FrontBlock | null {
  const items = toStories(data.highlights);
  if (!items.length) return null;
  return {
    html: `${frontSectionHead('Qué cambió frente a la semana anterior', { rule, aside: data.prevWeekLabel })}
              ${frontStories(items, { columns: 1 })}`,
    gap: 28,
    tail: 14,
  };
}

/** 8 · «Lo que se dijo en la semana» (solo con el motor). Sin ítems, no hay sección. */
function saidBlock(data: WeeklySummaryRenderData): FrontBlock | null {
  const ins = data.interpretation?.insights;
  if (!ins || !(['negative', 'neutral', 'positive'] as const).some((k) => (ins[k] ?? []).some(nonEmpty))) return null;
  // Sin rótulo de ventana a la derecha: la franja de edición ya dice la semana.
  return { html: frontSaidBlock(ins, { title: 'Lo que se dijo en la semana' }), gap: 28, tail: 12 };
}

/**
 * Color del delta de un indicador donde MENOS es mejor (la polarización: sus
 * bandas van de «sin división» a «polarizada»). El lambda arma ese delta sin
 * invertir el tono, así que la baja llegaría en rojo; aquí manda la dirección.
 */
function lowerIsBetter(dd: DeltaDisplay | null | undefined): string | undefined {
  if (!dd || !dd.hasBaseline) return undefined;
  if (dd.direction === 'down') return F.posText;
  if (dd.direction === 'up') return F.negText;
  return F.muted;
}

/** Lecturas: los 4 indicadores con su variación contra la semana anterior. */
function readingCells(data: WeeklySummaryRenderData): FrontFigure[] {
  const m = data.metrics;
  if (!m) return [];
  const cell = (label: string, metric: EmailMetric | undefined, opts: { stateColor?: boolean; deltaColor?: string } = {}): FrontFigure | null => {
    if (!metric) return null;
    const raw = metric.display.value ?? '—';
    // «5.5 / 10» → la cifra grande y el « / 10» chico a su lado.
    const scale = raw.match(/^(.*\S)\s*\/\s*10$/);
    const tone = metric.display.tone;
    return {
      label,
      value: scale ? scale[1] : raw,
      suffix: scale ? ' / 10' : undefined,
      // El color de la cifra solo aparece cuando el ESTADO lo pide (sobre umbral).
      valueColor: opts.stateColor && (tone === 'neg' || tone === 'warn') ? frontToneHex(tone) : undefined,
      // `'metric'`: un indicador siempre lleva flecha («↑ 2», no «2 más»), como en el Diario.
      hintHtml: frontDelta(metric.delta, opts.deltaColor, 'metric') || (metric.hint ? esc(metric.hint) : ''),
    };
  };
  return [
    cell('Indicador de crisis', m.crisis, { stateColor: true }),
    cell('Sentimiento neto', m.nss),
    cell('Salud de marca', m.bhi),
    cell('Polarización', m.polarization, { deltaColor: lowerIsBetter(m.polarization?.delta) }),
  ].filter((c): c is FrontFigure => c != null);
}

/** Semana contra semana: menciones y sentimiento, esta · anterior · cambio. */
function weekTable(data: WeeklySummaryRenderData): string {
  const { totals, prevTotals } = data;
  const cur = (n: number, pct?: number) =>
    `<span style="white-space:nowrap;"><strong style="color:${F.ink};">${fmtInt(n)}</strong>${pct == null ? '' : ` <span style="color:${F.muted};">· ${pct}%</span>`}</span>`;
  const prev = (n: number) => `<span style="color:${F.muted};white-space:nowrap;">${fmtInt(n)}</span>`;
  return frontTable(['', 'Esta semana', 'Anterior', 'Cambio'], [
    // El total y el neutral cambian sin que eso sea bueno o malo: van en gris.
    { labelHtml: 'Menciones', strong: true, cells: [cur(totals.total), prev(prevTotals.total), frontChange(data.totalDelta, F.muted)] },
    ...SENTIMENTS.map((s) => ({
      labelHtml: `${frontSwatch(s.color)}${s.label}`,
      cells: [
        cur(totals[s.key], share(totals[s.key], totals.total)),
        prev(prevTotals[s.key]),
        frontChange(data.sentimentDelta[s.key], frontCountDeltaColor(s.key, data.sentimentDelta[s.key])),
      ],
    })),
  ]);
}

/**
 * Aviso de composición (interpretación v1): qué parte de las menciones son
 * comentarios de usuarios en publicaciones de redes de la agencia. Solo
 * cuando pesa (5 % o más en alguna de las dos semanas); con menos es ruido.
 */
function compositionNote(data: WeeklySummaryRenderData): string {
  const c = data.interpretation?.composition;
  if (!c || !Number.isFinite(c.weekPct)) return '';
  const prev = c.prevWeekPct != null && Number.isFinite(c.prevWeekPct) ? Math.round(c.prevWeekPct) : null;
  if (Math.round(c.weekPct) < 5 && (prev == null || prev < 5)) return '';
  return esc(`${Math.round(c.weekPct)}% de las menciones de la semana son comentarios de usuarios en publicaciones de redes de la agencia${prev == null ? '' : ` · semana anterior: ${prev}%`}`);
}

/** Ritmo diario: cada día junto al mismo día de la semana anterior. */
function rhythmHtml(data: WeeklySummaryRenderData): string {
  const days = data.dailyCompare ?? [];
  if (!days.length) return '';
  const alt = 'Menciones por día, esta semana y la anterior: ' + days.map((d) => `${d.label}: ${d.cur} (antes ${d.prev})`).join('; ');
  const legend = frontLegend([{ color: F.ink, label: 'Esta semana' }, { color: F.bar, label: 'Anterior' }]);
  return `<div style="margin-top:20px;">${frontCaption('Menciones por día', legend)}</div>
              <div style="margin-top:10px;">${frontPairedColumns(days, { alt })}</div>`;
}

/** Tópicos: esta semana, la anterior, el cambio y qué parte fue negativa; y los que salieron. */
function topicsHtml(data: WeeklySummaryRenderData): string {
  const items = data.topicsCompare.slice(0, 8);
  if (!items.length) return frontNote('Sin menciones clasificadas por tópico en la semana.', { top: 18 });
  const rows = items.map((t) => {
    // Concentración negativa: el rojo es el dato (la mitad o más del tópico).
    const neg = t.negShare == null
      ? `<span style="color:${F.muted};">—</span>`
      : t.negShare >= 50
        ? `<strong style="color:${F.negText};">${t.negShare}%</strong>`
        : `${t.negShare}%`;
    return {
      labelHtml: esc(t.topic) + ((t.appearsIn ?? 0) > t.cur
        ? `<br><span style="color:${F.muted};font-size:12px;">aparece en ${fmtInt(t.appearsIn!)}</span>`
        : ''),
      cells: [
        `<strong style="color:${F.ink};">${fmtInt(t.cur)}</strong>`,
        `<span style="color:${F.muted};">${fmtInt(t.prev)}</span>`,
        // El volumen de un tópico cambia sin que eso sea bueno o malo: gris.
        frontChange(t.delta, F.muted),
        neg,
      ],
    };
  });
  const gone = (data.goneTopics ?? []).filter((t) => t.topic && t.prev > 0).slice(0, 4);
  const goneLine = gone.length
    ? frontNote(`Salieron de la conversación: ${gone.map((t) => `${frontStrong(t.topic)} (${fmtInt(t.prev)} la semana anterior)`).join(' · ')}.`, { top: 10 })
    : '';
  return `<div style="margin-top:20px;">${frontTableM(['Tópico', 'Esta', 'Anterior', 'Cambio', '% neg.'], rows, { firstWidth: '40%', hideOnMobile: [2] })}</div>
              ${goneLine}`;
}

/** 9 · «La semana en cifras»: lecturas, semana contra semana, nivel, ritmo diario, días pico y tópicos. */
function figuresBlock(data: WeeklySummaryRenderData): FrontBlock {
  const it = data.interpretation;
  const cells = readingCells(data);
  const level = frontLevelHtml(it?.sustainedLevel);
  return {
    html: `${frontSectionHead('La semana en cifras', { rule: 'thick', aside: `contra ${data.prevWeekLabel}` })}
              ${cells.length ? `<div style="margin-top:12px;">${frontFigures(cells)}</div>` : ''}
              <div style="margin-top:${cells.length ? 18 : 12}px;">${weekTable(data)}</div>
              ${frontNote(level, { top: 10 })}
              ${frontNote(compositionNote(data), { top: level ? 4 : 10 })}
              ${rhythmHtml(data)}
              ${frontPeaksHtml(it?.editorial?.peaks)}
              ${topicsHtml(data)}`,
    // Como en el Diario: el bloque de cifras abre con más aire que una sección.
    gap: 40,
  };
}

const sameStart = (title: string, text: string) => {
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  return norm(text).startsWith(norm(title).replace(/…$/, '').slice(0, 60));
};

/** «Lo más resonante»: las menciones con más interacciones, para aterrizar la semana en contenido concreto. */
function resonantBlock(data: WeeklySummaryRenderData): FrontBlock | null {
  const items = (data.topMentions ?? []).slice(0, 5);
  if (!items.length) return null;
  return {
    html: `${frontSectionHead('Lo más resonante', { aside: 'por interacciones' })}
              ${frontMentions(items.map((m) => ({
                source: m.sourceLabel,
                meta: [m.publishedAtLabel],
                tone: m.tone,
                aside: m.engagementLabel,
                // En redes el título suele ser el inicio del mismo texto; si lo repite, se omite.
                title: m.title && !sameStart(m.title, m.snippet) ? m.title : null,
                text: m.snippet,
                url: m.url,
                imageUrl: m.imageUrl,
              })))}`,
    gap: 24,
    tail: 12,
  };
}

/**
 * Nota de metodología del semanal con el motor. Sin cifras propias (solo las
 * ventanas y la base mínima de los porcentajes). Va en el pie del correo.
 */
export function buildWeeklyMethodologyNote(opts: { weekLabel: string; prevWeekLabel: string; minDeltaBase: number }): string {
  return [
    `Las cifras de menciones y sentimiento cuentan menciones pertinentes (se excluye la pertinencia baja) de la semana cerrada (${opts.weekLabel}) contra la anterior (${opts.prevWeekLabel}), en días de Puerto Rico; es la misma base que el dashboard. La tabla de tópicos cuenta cada mención en su tópico principal; «aparece en» suma además las menciones donde el tópico es tema secundario.`,
    'Un comentario cuenta el día en que se escribió; si responde a una publicación de más de 2 días, se presenta como reacción tardía con la fecha de esa publicación.',
    'Si el peso de los comentarios en redes de la agencia cambia mucho entre semanas, los totales no comparan el mismo tipo de conversación.',
    `Las variaciones en porcentaje se muestran solo si la base previa llega a ${opts.minDeltaBase} menciones; con menos, se muestra la diferencia en menciones.`,
  ].join(' ');
}

/** Las cifras que cambiaron, en una línea: respaldo de la vista previa del inbox. */
function figuresPreheader(data: WeeklySummaryRenderData): string {
  const parts: string[] = [];
  const td = data.totalDelta;
  parts.push(`${fmtInt(data.totals.total)} menciones vs ${fmtInt(data.prevTotals.total)}${td.hasBaseline && td.value ? ` (${td.value})` : ''}`);
  const neg = data.sentimentDelta.negative;
  if (neg.hasBaseline && neg.value) parts.push(`negativo ${neg.value}`);
  const crisis = data.metrics?.crisis;
  if (crisis?.display.value) {
    const d = crisis.delta?.hasBaseline && crisis.delta.value ? ` (${crisis.delta.value})` : '';
    parts.push(`riesgo de crisis ${crisis.display.value}${d}`);
  }
  return parts.join(' · ');
}

/**
 * Vista previa del inbox (lo que se lee bajo el asunto). El asunto es el
 * titular; la vista previa es la BAJADA, que cuenta el segundo hecho de la
 * semana. Sin bajada (legacy o motor sin ella): el volumen contra la semana
 * anterior y los dos movimientos que más pesan.
 */
export function weeklyPreheader(data: WeeklySummaryRenderData): string {
  const deck = stripTags(data.interpretation?.editorial?.deck ?? '');
  return deck || figuresPreheader(data);
}

// ------------------------------------------------------------
// Render principal
// ------------------------------------------------------------

export function renderWeeklySummaryHtml(data: WeeklySummaryRenderData): string {
  const it = data.interpretation;
  const ed = it?.editorial;
  const hasAttention = nonEmpty(ed?.attention);
  const hasIssues = Boolean(it?.openIssues);

  const contentRows = frontFlow([
    ...leadBlocks(data),
    storiesBlock(data),
    { html: frontAttention(hasAttention ? ed?.attention : null), gap: 28 },
    // Sin filete cuando arriba está el recuadro de atención, que ya cierra con uno.
    hasIssues ? { html: frontOpenIssuesBlock(it?.openIssues, ed?.issueTitles, { rule: hasAttention ? 'none' : 'thin' }), gap: 28, tail: 14 } : null,
    changesBlock(data, hasAttention && !hasIssues ? 'none' : 'thin'),
    saidBlock(data),
    figuresBlock(data),
    resonantBlock(data),
    data.dashboardUrl ? { html: frontAction(data.dashboardUrl, 'Abrir la semana en el dashboard'), gap: 28 } : null,
  ]);

  // Solo con el motor (interpretation); en legacy el pie no lleva nota extra.
  const methodology = [it?.methodologyNote?.trim(), interpretationMethodologyNote(it?.sustainedLevel, it?.openIssues)].filter(Boolean).join(' ');

  return frontDocument({
    title: `${RADAR_BRAND.full} · Semanal · ${data.agencyShortName} · ${data.weekLabel}`,
    preheader: weeklyPreheader(data),
    kind: 'weekly',
    agency: frontAgency(data.agencyName),
    dateLabel: data.weekLabel,
    contentRows,
    footerExtra: methodology || null,
  });
}
