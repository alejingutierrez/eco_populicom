/**
 * Template HTML del REPORTE DIARIO de Radar by Citizen Echo.
 *
 * Cromo «Primera plana» (dic 2026): el correo se lee como la portada de un
 * diario. El TITULAR va primero y grande; las cifras, al final. Orden:
 *
 *   1. Cabecera y franja de edición (Diario · agencia · fecha).
 *   2. Antetítulo, titular, bajada y foto opcional de la nota.
 *   3. El hecho principal (párrafo) y «El contexto».
 *   4. «También ayer»: los demás hechos del día, cada uno con su titular.
 *   5. «Atención prioritaria sugerida» (solo si el motor la escribió).
 *   6. Asuntos abiertos: tema, punto abierto y sus líneas de dato.
 *   7. «Lo que se dijo en la semana», rotulado por tono.
 *   8. «La semana en cifras»: lecturas, nivel, columnas por día, días pico
 *      y tópicos.
 *
 * La prosa no lleva conteos ni variaciones: eso vive en el bloque 8, con las
 * mismas cifras del dashboard (formatMetric / formatDelta). Los bloques 2 a 6
 * dependen de textos opcionales (`interpretation.editorial`, `headline`,
 * `highlights`): si faltan —bundle viejo del lambda, camino legacy, borrador
 * degradado— el bloque no se emite y el correo se lee igual.
 */

import type { DeltaDisplay } from '../format/metrics-display';
import { fmtInt, esc, type EmailMetric } from './chrome';
import { splitLeadStrong, type EditorialText } from './editorial';
import {
  RADAR_BRAND,
  frontAttention,
  frontColumns,
  frontCountDeltaColor,
  frontCta,
  frontDeck,
  frontDelta,
  frontDocument,
  frontFigures,
  frontHeadline,
  frontKicker,
  frontNote,
  frontPairs,
  frontPhoto,
  frontProse,
  frontRow,
  frontSectionHead,
  frontStories,
  frontStrong,
  frontToneHex,
  type FrontFigure,
  type FrontPair,
  type FrontStory,
} from './frontpage';
import { frontLevelHtml, frontOpenIssuesBlock, frontPeaksHtml, frontSaidBlock } from './frontpage-blocks';
import { interpretationMethodologyNote } from './interpretation-blocks';
import type { OpenIssuesResult } from '../narratives/open-issues';
import type { SustainedLevel } from '../narratives/sustained-level';

export interface DailyReportRenderData {
  agencyName: string;
  /** Siglas de la agencia destinataria (ej. "DDEC", "AAA"). Se usa en `<title>`. */
  agencyShortName: string;
  agencyKicker: string;
  periodLabel: string;
  updatedAtLabel: string;
  /**
   * Fecha de la edición para la franja de cabecera («lunes 7 dic 2026»).
   * Opcional: sin ella se usa el día de `updatedAtLabel` con el año del periodo.
   */
  issueDateLabel?: string;
  totals: {
    negative: number;
    neutral: number;
    positive: number;
    total: number;
  };
  deltaVsPrev: {
    negative: number;
    neutral: number;
    positive: number;
  };
  /**
   * Deltas de sentimiento ya formateados con `formatDelta` (@eco/shared/format).
   * Opcional y retro-compatible: si falta, el termómetro cae al cálculo local
   * `signedPct()`/`deltaWord()` a partir de `deltaVsPrev`.
   */
  deltaDisplay?: {
    negative: DeltaDisplay;
    neutral: DeltaDisplay;
    positive: DeltaDisplay;
  };
  /**
   * Legado: URL del PNG de QuickChart. Desde el cromo Instrumento (sep 2026)
   * la tendencia se dibuja con tablas HTML a partir de `dailySeries`; el
   * campo se ignora y queda opcional para no romper bundles viejos del lambda.
   */
  chartImageUrl?: string;
  dailySeries: Array<{
    date: string;
    dayLabel: string;
    negative: number;
    neutral: number;
    positive: number;
  }>;
  topicsTable: Array<{
    topic: string;
    subtopics: string;
    total: number;
    /**
     * Menciones donde este tópico aparece pero no como su tema principal.
     * MET-04: el correo lo muestra en gris junto a la cifra («· aparece en N»,
     * N = principal + secundarias); el orden sigue siendo por tema principal.
     */
    secondaryCount: number;
    negative: number;
    neutral: number;
    positive: number;
    /** Fila agregada de tópicos que no entraron al top — se renderiza en gris */
    isOther?: boolean;
    /** Menciones sin tópico (aún en proceso) — se renderiza en gris suave */
    isUnclassified?: boolean;
  }>;
  insights: {
    negative: string[];
    neutral: string[];
    positive: string[];
  };
  /**
   * El lede del correo (ago 2026, «opción B» de la ronda de moldes con el
   * cliente): titular + párrafo corto que explica + viñetas que también
   * explican. Antes era un párrafo único de 120–160 palabras; se partió porque
   * el lector lo abre en el teléfono a las 6 a.m. y no lo leía entero.
   *
   * `headline` y `highlights` son opcionales para que un bundle viejo del
   * lambda (que solo manda `paragraph`) siga renderizando sin romperse.
   */
  dailySummary: {
    label: string;
    /** Titular de 8–16 palabras, sin cifras. Si falta, el bloque abre por el párrafo. */
    headline?: string;
    paragraph: string;
    /** 2–4 viñetas; cada una cuenta un hecho con su cifra de apoyo. */
    highlights?: string[];
  };
  /**
   * Indicadores compuestos ya formateados con `formatMetric`/`formatDelta`
   * (@eco/shared/format) — misma fuente que el dashboard. Se renderizan como
   * tiles numéricos con el delta vs los 7 días previos como línea de apoyo.
   * Opcional y retro-compatible: si falta, la sección no se renderiza.
   */
  metrics?: {
    crisis: EmailMetric;
    bhi: EmailMetric;
    nss: EmailMetric;
    polarization?: EmailMetric;
    velocity?: EmailMetric;
    engagementRate?: EmailMetric;
  };
  /** URL a la landing de Overview del dashboard para el CTA. */
  overviewUrl?: string;
  /**
   * Foto de la nota del día (opcional). Se muestra bajo el titular del
   * resumen; sin URL el bloque no se emite y el correo se lee igual.
   */
  heroImage?: { url: string; alt?: string | null; caption?: string | null } | null;
  /**
   * Interpretación v1 (WP-6, spec 11.1). Solo lo manda el lambda cuando el
   * correo lleva el texto del motor (`composer_mode = agentic`). Ausente, el
   * correo sale exactamente como siempre (legacy y shadow).
   */
  interpretation?: DailyInterpretation;
}

export interface DailyInterpretation {
  /** Ventana del rótulo de Insights: «últimos 7 días». */
  insightsWindowLabel?: string;
  /**
   * Chip de composición: qué parte de las menciones son comentarios de
   * usuarios en publicaciones de redes de la agencia, con la semana previa.
   */
  composition?: { weekPct: number; prevWeekPct: number | null } | null;
  /** Nota de metodología al pie del contenido (texto plano). */
  methodologyNote?: string | null;
  /**
   * INT-01: nivel de negatividad a 14 y 28 días (va bajo las lecturas, junto a
   * las variaciones) y asuntos abiertos (sección propia tras el resumen).
   * Ausentes, el correo no cambia.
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
// Helpers locales
// ------------------------------------------------------------

type Sentiment = 'negative' | 'neutral' | 'positive';

function pct(n: number, total: number): number {
  if (!total) return 0;
  return Math.round((n / total) * 100);
}

const stripTags = (s: string) => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const nonEmpty = (x: string | null | undefined): x is string => Boolean(x && stripTags(x));

/**
 * Delta de conteo: el DeltaDisplay del formato compartido si el lambda lo
 * mandó; si no (bundle viejo), uno equivalente armado con `deltaVsPrev`, que
 * ya viene como % vs los 7 días previos.
 */
function countDelta(data: DailyReportRenderData, s: Sentiment): DeltaDisplay {
  const given = data.deltaDisplay?.[s];
  if (given) return given;
  const r = Math.round(data.deltaVsPrev[s]);
  const direction = r > 0 ? 'up' : r < 0 ? 'down' : 'flat';
  return {
    word: r > 0 ? 'sube' : r < 0 ? 'baja' : 'estable',
    direction,
    arrow: r > 0 ? '▲' : r < 0 ? '▼' : '·',
    value: r > 0 ? `+${r}%` : r < 0 ? `−${Math.abs(r)}%` : '0%',
    magnitude: r,
    hasBaseline: true,
    tone: 'neutral',
  };
}

/** Fecha de la edición para la franja: la que mande el lambda, o el día de `updatedAtLabel` con el año del periodo. */
function editionDate(data: DailyReportRenderData): string {
  const given = data.issueDateLabel?.trim();
  if (given) return given;
  const day = (data.updatedAtLabel ?? '').split(',')[0].trim();
  const year = (data.periodLabel.match(/\b(20\d{2})\b/) ?? [])[1];
  return [day, year].filter(Boolean).join(' ') || data.periodLabel;
}

/** «Resumen del día · 6 dic» → «Ayer · 6 dic». Sin día en el rótulo, el rótulo tal cual. */
function dayKicker(data: DailyReportRenderData): string {
  const lbl = (data.dailySummary.label ?? '').trim();
  const i = lbl.indexOf('·');
  const day = i >= 0 ? lbl.slice(i + 1).trim() : '';
  return day ? `Ayer · ${day}` : (lbl || 'Resumen del día');
}

// ------------------------------------------------------------
// Secciones
// ------------------------------------------------------------

/** 2 y 3 · Antetítulo, titular, bajada, foto, hecho principal y contexto. */
function renderLead(data: DailyReportRenderData): string {
  const s = data.dailySummary;
  const ed = data.interpretation?.editorial;
  const headline = (s.headline ?? '').trim() || `Conversación pública, ${data.periodLabel}`;
  const top = frontRow(`${frontKicker(dayKicker(data))}
              ${frontHeadline(headline)}
              ${frontDeck(ed?.deck)}`, { top: 26 });
  const photo = frontRow(frontPhoto(data.heroImage ? { ...data.heroImage, alt: data.heroImage.alt ?? headline } : null), { top: 20 });
  const body = frontRow(`${frontProse(s.paragraph)}
              ${frontProse(ed?.context, { runIn: 'El contexto.', top: 12 })}`, { top: 18 });
  return `${top}${photo}${body}`;
}

/** 4 · «También ayer»: los demás hechos del día. Con titular van de a dos; sin él (texto legacy), en lista. */
function renderStories(data: DailyReportRenderData): string {
  const items: FrontStory[] = (data.dailySummary.highlights ?? [])
    .filter(nonEmpty)
    .slice(0, 4)
    .map((h) => {
      const p = splitLeadStrong(h);
      return { title: p.title, bodyHtml: p.body };
    });
  if (!items.length) return '';
  const titled = items.every((x) => x.title);
  return frontRow(`${frontSectionHead(titled ? 'También ayer' : 'Para resaltar')}
              <div style="margin-top:${titled ? 12 : 0}px;">${frontStories(items, { columns: titled ? 2 : 1 })}</div>`, { top: 26 });
}

/** 8 · «La semana en cifras»: lecturas, nivel, columnas por día, días pico y tópicos. */
function renderFigures(data: DailyReportRenderData): string {
  const { totals } = data;
  const it = data.interpretation;
  const neg = countDelta(data, 'negative');
  const cells: FrontFigure[] = [
    { label: 'Menciones', value: fmtInt(totals.total), hintHtml: 'en 7 días' },
    {
      label: 'Negativas',
      value: fmtInt(totals.negative),
      hintHtml: frontDelta(neg, frontCountDeltaColor('negative', neg)) || `${pct(totals.negative, totals.total)}% del total`,
    },
  ];
  const metricCell = (labelText: string, m: EmailMetric | undefined, stateColor: boolean): FrontFigure | null => {
    if (!m) return null;
    const tone = m.display.tone;
    return {
      label: labelText,
      value: m.display.value ?? '—',
      // El color de la cifra solo aparece cuando el ESTADO lo pide (sobre umbral).
      valueColor: stateColor && (tone === 'neg' || tone === 'warn') ? frontToneHex(tone) : undefined,
      hintHtml: frontDelta(m.delta, undefined, 'metric') || (m.hint ? esc(m.hint) : ''),
    };
  };
  const metricCells = [
    metricCell('Indicador de crisis', data.metrics?.crisis, true),
    metricCell('Sentimiento neto', data.metrics?.nss, false),
  ].filter((c): c is FrontFigure => Boolean(c));
  if (metricCells.length) {
    cells.push(...metricCells);
  } else {
    // Sin métricas (bundle viejo): las cuatro cifras son los conteos.
    const neu = countDelta(data, 'neutral');
    const pos = countDelta(data, 'positive');
    cells.push(
      { label: 'Neutrales', value: fmtInt(totals.neutral), hintHtml: frontDelta(neu, frontCountDeltaColor('neutral', neu)) },
      { label: 'Positivas', value: fmtInt(totals.positive), hintHtml: frontDelta(pos, frontCountDeltaColor('positive', pos)) },
    );
  }

  // Línea de apoyo: el día de ayer y el nivel a 14 y 28 días (no es la variación).
  const series = data.dailySeries;
  const last = series[series.length - 1];
  const notes: string[] = [];
  if (last) {
    const dayTotal = last.negative + last.neutral + last.positive;
    notes.push(`Ayer, ${esc(last.dayLabel)}: ${frontStrong(fmtInt(dayTotal))} ${dayTotal === 1 ? 'mención' : 'menciones'}, ${frontStrong(fmtInt(last.negative))} ${last.negative === 1 ? 'negativa' : 'negativas'}`);
  }
  const level = frontLevelHtml(it?.sustainedLevel);
  if (level) notes.push(level);
  const c = it?.composition;
  // El aviso de composición importa cuando los comentarios pesan; con 0–4 % es ruido.
  const composition = c && Number.isFinite(c.weekPct) && (Math.round(c.weekPct) >= 5 || (c.prevWeekPct != null && Math.round(c.prevWeekPct) >= 5))
    ? esc(`${Math.round(c.weekPct)}% de las menciones son comentarios de usuarios en publicaciones de redes de la agencia${c.prevWeekPct != null && Number.isFinite(c.prevWeekPct) ? ` · 7 días previos: ${Math.round(c.prevWeekPct)}%` : ''}`)
    : '';

  const chart = series.length
    ? frontColumns(
        series.map((d, i) => ({
          label: d.dayLabel,
          total: d.negative + d.neutral + d.positive,
          negative: d.negative,
          emphasis: i === series.length - 1,
        })),
        { alt: 'Menciones por día (en rojo, las negativas): ' + series.map((d) => `${d.dayLabel}: ${d.negative + d.neutral + d.positive} menciones, ${d.negative} negativas`).join('; ') },
      )
    : frontNote('Sin datos en el periodo.');

  return frontRow(`${frontSectionHead('La semana en cifras', { rule: 'thick', aside: `${data.periodLabel} · contra los 7 días previos` })}
              <div style="margin-top:12px;">${frontFigures(cells)}</div>
              ${frontNote(notes.join(' · '), { top: 12 })}
              ${frontNote(composition, { top: 4 })}
              <div style="margin-top:18px;">${chart}</div>
              ${frontPeaksHtml(it?.editorial?.peaks)}
              ${renderTopics(data)}`, { top: 28 });
}

/** «· aparece en N» en gris, solo si el tópico aparece en más menciones que las suyas. */
function appearsInHtml(total: number, secondary: number | undefined): string {
  const n = Number(secondary ?? 0);
  return n > 0 ? ` <span style="color:#8a8a8a;font-weight:400;white-space:nowrap;">· aparece en ${fmtInt(total + n)}</span>` : '';
}

/** Tópicos: top 5 con nombre; el resto se pliega en «Otros tópicos». Dos columnas. */
function renderTopics(data: DailyReportRenderData): string {
  const named = data.topicsTable.filter((t) => !t.isOther && !t.isUnclassified);
  const folded = named.slice(5);
  const prevOther = data.topicsTable.find((t) => t.isOther);
  // MET-04: la cifra es «menciones del tema» (tema principal); al lado, en gris,
  // en cuántas aparece contando también cuando es secundario.
  const rows: FrontPair[] = named.slice(0, 5).map((t) => ({ label: t.topic, valueHtml: fmtInt(t.total) + appearsInHtml(t.total, t.secondaryCount) }));
  if (folded.length > 0 || prevOther) {
    rows.push({
      // Si se pliegan tópicos aquí, el «(N)» del rótulo original quedaría corto: un rótulo plano nunca miente.
      label: folded.length > 0 ? 'Otros tópicos' : (prevOther?.topic ?? 'Otros tópicos'),
      valueHtml: fmtInt((prevOther?.total ?? 0) + folded.reduce((s, t) => s + t.total, 0)),
      muted: true,
    });
  }
  for (const t of data.topicsTable.filter((x) => x.isUnclassified)) {
    rows.push({ label: t.topic, valueHtml: fmtInt(t.total), muted: true });
  }
  if (!rows.length) return frontNote('Sin menciones clasificadas por tópico en este periodo.', { top: 18 });
  return `<div style="margin-top:18px;">${frontPairs(rows, { columns: 2 })}</div>`;
}

/**
 * Texto de la nota de metodología del diario con el motor. Sin cifras propias
 * (solo la ventana y la base mínima de los porcentajes).
 */
export function buildDailyMethodologyNote(opts: { periodLabel: string; dayLabel: string; minDeltaBase: number }): string {
  return [
    `Las cifras cuentan menciones pertinentes (se excluye la pertinencia baja) de los 7 días cerrados (${opts.periodLabel}), en hora de Puerto Rico; es la misma base que el dashboard.`,
    `El resumen del día usa lo escrito el ${opts.dayLabel}. Un comentario cuenta el día en que se escribió; si responde a una publicación de más de 2 días, se presenta como reacción tardía con la fecha de esa publicación.`,
    'Cada mención cuenta en su tópico principal; «aparece en» suma además las menciones donde el tópico es tema secundario.',
    'Los comentarios de Instagram llegan con horas de retraso, así que el último día puede subir en el próximo reporte.',
    `Las variaciones en porcentaje se muestran solo si la base previa llega a ${opts.minDeltaBase} menciones; con menos, se muestra la diferencia en menciones.`,
  ].join(' ');
}

/** Las cifras que cambiaron, en una línea: respaldo de la vista previa del inbox. */
function figuresPreheader(data: DailyReportRenderData): string {
  const parts = [`${fmtInt(data.totals.total)} menciones en 7 días`];
  const neg = countDelta(data, 'negative');
  parts.push(`negativo ${fmtInt(data.totals.negative)}${neg.hasBaseline && neg.value ? ` (${neg.value})` : ''}`);
  const crisis = data.metrics?.crisis;
  if (crisis?.display.value) {
    const d = crisis.delta?.hasBaseline && crisis.delta.value ? ` (${crisis.delta.value})` : '';
    parts.push(`riesgo de crisis ${crisis.display.value}${d}`);
  }
  return parts.join(' · ');
}

/**
 * Vista previa del inbox (lo que se lee bajo el asunto). El asunto es el
 * titular; la vista previa es la BAJADA, que cuenta el segundo hecho del día.
 * Sin bajada (legacy o motor sin ella), las cifras que cambiaron.
 */
export function dailyPreheader(data: DailyReportRenderData): string {
  const deck = stripTags(data.interpretation?.editorial?.deck ?? '');
  return deck || figuresPreheader(data);
}

// ------------------------------------------------------------
// Render principal
// ------------------------------------------------------------

export function renderDailyReportHtml(data: DailyReportRenderData): string {
  const it = data.interpretation;
  const ed = it?.editorial;
  const hasAttention = Boolean(ed?.attention && ed.attention.replace(/<[^>]+>/g, '').trim());
  const rows = [
    renderLead(data),
    renderStories(data),
    frontRow(frontAttention(ed?.attention), { top: 28 }),
    it?.openIssues ? frontRow(frontOpenIssuesBlock(it.openIssues, ed?.issueTitles, { rule: hasAttention ? 'none' : 'thin' }), { top: 28 }) : '',
    frontRow(frontSaidBlock(data.insights, {
      title: 'Lo que se dijo en la semana',
      aside: it?.insightsWindowLabel?.trim() || null,
      empty: 'Sin señal suficiente para destacar algo en este periodo.',
    }), { top: it?.openIssues ? 14 : 28 }),
    renderFigures(data),
    frontRow(frontCta(data.overviewUrl || '#', 'Abrir el dashboard'), { top: 28 }),
  ].filter(Boolean);

  // Solo con el motor (interpretation); en legacy el pie no lleva nota extra.
  const methodology = [it?.methodologyNote?.trim(), interpretationMethodologyNote(it?.sustainedLevel, it?.openIssues)].filter(Boolean).join(' ');

  return frontDocument({
    title: `${RADAR_BRAND.full} · Diario · ${data.agencyShortName} · ${data.periodLabel}`,
    preheader: dailyPreheader(data),
    kind: 'daily',
    agency: data.agencyName,
    dateLabel: editionDate(data),
    contentRows: rows.join('\n'),
    footerExtra: methodology || null,
  });
}
