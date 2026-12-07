/**
 * Template HTML del correo editorial de alerta de crisis.
 *
 * Cromo «Primera plana» (dic 2026): el titular del editorial va primero y
 * grande; las cifras, en una franja bajo la bajada. Es el único correo donde
 * el estado manda sobre el cromo: la BANDA (CRISIS / ALERTA / ELEVADO) decide
 * la etiqueta de la franja de edición y su color, porque aquí el color ES el
 * dato. Orden:
 *
 *   antetítulo → titular → bajada (el lede) → foto opcional → franja de
 *   cifras (indicador contra el umbral, negativas del día, severidad y
 *   velocidad) → episodio abierto (solo en un reaviso) → gráfica de 14 días →
 *   «Qué lo está empujando» → el cuerpo → atención prioritaria (opcional) →
 *   voces → «Quién lo está diciendo» → contexto → acción.
 *
 * Variantes: primer aviso, reaviso (lleva el bloque del episodio), aviso por
 * un día ya cerrado (lleva la nota que lo explica antes de las cifras) y el
 * correo de cierre del episodio (`renderCrisisCloseHtml`).
 *
 * Compatibilidad: estilos en línea + tablas (Gmail, Outlook, Apple Mail).
 */

import { formatMetric } from '../format/metrics-display';
import { esc, fmtInt } from './chrome';
import { daysLabelEs } from '../crisis/episode';
import {
  FRONT as F,
  RADAR_BRAND,
  frontAttention,
  frontDeck,
  frontDocument,
  frontFigures,
  frontHeadline,
  frontKicker,
  frontNote,
  frontPhoto,
  frontProse,
  frontQuote,
  frontSectionHead,
  frontStories,
  frontStrong,
  frontTable,
  type FrontFigure,
  type FrontState,
  type FrontStory,
} from './frontpage';
import {
  frontAction,
  frontAgency,
  frontFlow,
  frontInline,
  frontMentions,
  frontRuled,
  frontScoreColumns,
  frontSplitStory,
  frontUnquote,
  type FrontBlock,
} from './frontpage-kit';

export interface CrisisAlertRenderData {
  agencyName: string;
  agencyShortName: string;
  /** Etiqueta del momento (ej. "lun 18 may · 1:42 p.m. AST"). */
  detectedAtLabel: string;
  /** Día calendario AST sobre el que se computó la crisis (ej. "18 mayo"). */
  triggerDayLabel: string;
  /**
   * El día detonante ya cerró: el aviso sale a la mañana siguiente porque el
   * día cruzó el umbral con menciones que llegaron tarde. El correo lo dice.
   */
  triggerDayClosed?: boolean;

  band: 'NORMAL' | 'ELEVADO' | 'ALERTA' | 'CRISIS';

  /** Indicadores del bloque numérico: la franja de cifras bajo la bajada. */
  metrics: {
    crisisRiskScore: number;
    crisisRiskScore24hAgo: number | null;
    crisisSeverity: number;
    /**
     * Display del tile "Velocidad": cambio % del volumen de HOY (día parcial
     * en curso) vs el promedio de los 7 días previos AL MISMO CORTE HORARIO
     * (decisión ago 2026 — la crisisVelocity interna, clamp del z-score, se
     * leía como "0%" en crisis sin pico de volumen; la fórmula del score NO
     * cambió, solo lo que se muestra). null cuando no hay historial suficiente.
     */
    volumeVsAvg7Pct: number | null;
  };

  /** Conteo del día detonante + comparación. */
  volume: {
    totalMentions: number;
    negativeCount: number;
    negativeShare: number;
    prevDayTotal: number | null;
    prevDayNegative: number | null;
  };

  /** Top 3 tópicos con concentración negativa (ordenados por share). */
  topNegativeTopics: Array<{
    topic: string;
    total: number;
    negative: number;
    negativeShare: number;
  }>;

  /** Top 3 municipios con concentración negativa. */
  topNegativeMunicipalities: Array<{
    municipality: string;
    total: number;
    negative: number;
  }>;

  /** Voces destacadas (4–6 menciones negativas representativas con link). */
  highlightedMentions: Array<{
    sourceLabel: string;
    snippet: string;
    url: string | null;
    publishedAtLabel: string;
    /** Opcional: og:image scrappeada de la URL. Si falta, se renderiza sin foto. */
    imageUrl?: string | null;
    /** Opcional: red o tipo de fuente ("Facebook", "Noticias"), si `sourceLabel` es el medio o la cuenta. */
    networkLabel?: string | null;
    /** Opcional: interacciones de la mención, ya formateadas ("1,726 interacciones"). */
    engagementLabel?: string | null;
  }>;

  /**
   * Legado: PNG de QuickChart. Desde el cromo Instrumento (sep 2026) la
   * evolución se dibuja con tablas HTML desde `scoreTrend`; se ignora.
   */
  scoreTrendImageUrl?: string;
  /**
   * Crisis Score de los últimos días (hasta 14), en escala pública 0–100,
   * del más viejo al más nuevo. Con menos de 2 puntos el bloque se oculta.
   */
  scoreTrend?: Array<{ label: string; score: number }>;
  /** Umbral de la banda ALERTA en escala 0–100 (default 40). */
  scoreThreshold?: number;

  /**
   * Imagen "hero" del periodo. Se obtiene scrappeando el og:image de la
   * mención más relevante (top engagement entre las negativas). Si ninguna
   * mención expone una imagen utilizable, se deja vacío y se oculta el bloque.
   */
  heroImageUrl?: string | null;
  /** Pie de foto opcional (ej. "Captura · ElNuevoDia.com · 18 may"). */
  heroImageCaption?: string | null;

  /** Salida editorial del LLM. */
  editorial: {
    headline: string;
    lede: string;
    bodyParagraphsHtml: string[];
    representativeVoices: Array<{
      quote: string;
      attribution: string;
      tone: 'negative' | 'neutral' | 'positive';
    }>;
    drivers: Array<{ label: string; description: string }>;
    closing: string;
  };

  /**
   * Contexto del episodio cuando el correo es un REAVISO (COR-02): desde
   * cuándo está abierto y qué cambió desde el aviso anterior. Ausente en el
   * primer aviso — el correo sale igual que siempre.
   */
  episode?: CrisisEpisodeRenderContext | null;

  /**
   * «Atención prioritaria sugerida» («Primera plana», dic 2026). HTML en línea.
   * Opcional: hoy ningún lambda la produce; si llega, se pinta entre filetes
   * tras el cuerpo. Vacía o ausente, el bloque no se emite.
   */
  attention?: string | null;

  /** URL a la vista de crisis de la agencia (Overview con el detalle de riesgo abierto). */
  dashboardUrl: string;
}

/** Una lectura del episodio: las cifras del día en que salió un aviso. */
export interface CrisisEpisodeReading {
  /** Día al que pertenecen las cifras ("18 nov"). */
  dayLabel: string;
  /** Crisis score 0–1. */
  score: number;
  totalMentions: number;
  negativeCount: number;
}

export interface CrisisEpisodeRenderContext {
  /** Número de este aviso dentro del episodio (2 = primer reaviso). */
  alertNumber: number;
  /** Cuándo salió el primer aviso ("16 nov, 2:10 p.m."). */
  openedAtLabel: string;
  /** Días calendario abierto, contando el de apertura. */
  daysOpen: number;
  /** Cuándo salió el aviso anterior ("17 nov, 2:15 p.m."). */
  previousAtLabel: string;
  previous: CrisisEpisodeReading;
  current: CrisisEpisodeReading;
  /** Lectura más alta del episodio hasta ahora (incluye la actual). */
  peak: { score: number; dayLabel: string };
}

export interface CrisisCloseRenderData {
  agencyName: string;
  agencyShortName: string;
  /** Momento del cierre ("21 nov · 8:05 a.m. AST"). */
  closedAtLabel: string;
  /** Cuándo salió el primer aviso del episodio. */
  openedAtLabel: string;
  /** Días calendario del episodio: del primer aviso al último día sobre el umbral o con aviso. */
  daysOpen: number;
  /** Avisos enviados durante el episodio. */
  alertsSent: number;
  /** El día cerrado que terminó bajo el umbral. */
  closedDay: {
    dayLabel: string;
    /** null = ese día no tuvo menciones suficientes para calcular el índice. */
    score: number | null;
    severity: number | null;
    totalMentions: number;
    negativeCount: number;
  };
  peak: { score: number; dayLabel: string };
  /** Umbral de la regla en escala interna 0–1 (0.40). */
  threshold: number;
  /** Severidad mínima de la regla (0 = no aplica). */
  severityMin: number;
  /** Titular del primer aviso, para que el lector reconozca de qué episodio se trata. */
  firstHeadline?: string | null;
  scoreTrend?: Array<{ label: string; score: number }>;
  dashboardUrl: string;
}
// ------------------------------------------------------------
// Banda → estado
// ------------------------------------------------------------

type Band = CrisisAlertRenderData['band'];

/** La banda decide el color de la franja de edición: rojo en CRISIS y ALERTA, ámbar en ELEVADO, tinta en NORMAL. */
function bandState(band: Band): FrontState | null {
  if (band === 'CRISIS' || band === 'ALERTA') return 'crisis';
  if (band === 'ELEVADO') return 'warn';
  return null;
}

function bandLabelEs(band: Band): string {
  if (band === 'CRISIS') return 'Crisis';
  if (band === 'ALERTA') return 'Alerta';
  if (band === 'ELEVADO') return 'Elevado';
  return 'Normal';
}

/** Etiqueta de la franja de edición según la banda. */
function bandEdition(band: Band): string {
  if (band === 'CRISIS') return 'Crisis';
  if (band === 'ALERTA') return 'Alerta de crisis';
  if (band === 'ELEVADO') return 'Riesgo elevado';
  return 'Riesgo de crisis';
}

function fmtPct(n: number | null | undefined): string {
  if (n == null || Number.isNaN(n)) return '—';
  return `${Math.round(n * 100)}%`;
}

const stripTags = (s: string) => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const nonEmpty = (x: string | null | undefined): x is string => Boolean(x && stripTags(x));
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
const faded = (s: string) => `<span style="color:${F.muted};white-space:nowrap;">${esc(s)}</span>`;

// ------------------------------------------------------------
// Secciones
// ------------------------------------------------------------

/**
 * Franja de cifras entre filetes. Mismas representaciones que el dashboard:
 * el indicador vía formatMetric y los subcomponentes 0–1 como %. «Velocidad»
 * es el cambio % del volumen a esta hora frente al promedio de 7 días al
 * mismo corte (la crisisVelocity interna se leía como «0%» sin pico).
 */
function figuresBlock(data: CrisisAlertRenderData): FrontBlock {
  const m = data.metrics;
  const v = data.volume;
  const thr = data.scoreThreshold ?? 40;
  const over = Math.round(m.crisisRiskScore * 100) >= thr;
  const cells: FrontFigure[] = [
    {
      label: 'Indicador de crisis',
      value: formatMetric('crisis', m.crisisRiskScore).value || '—',
      // En rojo solo cuando el ESTADO lo pide: el día está en o sobre el umbral.
      valueColor: over ? F.neg : undefined,
      hintHtml: esc(over ? `${data.episode ? 'sigue sobre' : 'cruzó'} el umbral, que es ${thr}%` : `bajo el umbral, que es ${thr}%`),
    },
    {
      label: 'Menciones negativas',
      value: fmtInt(v.negativeCount),
      hintHtml: esc(v.totalMentions > 0
        ? `${fmtPct(v.negativeShare)} de ${v.totalMentions === 1 ? 'la única' : `las ${fmtInt(v.totalMentions)}`} del día`
        : 'sin menciones en el día'),
    },
    { label: 'Severidad', value: fmtPct(m.crisisSeverity), hintHtml: 'negativas, solas y frente a lo usual' },
  ];
  // Una velocidad de cuatro cifras («+1,240%») no cabe en la cuarta celda del
  // teléfono: en ese caso va en la nota de abajo.
  let velocityNote = '';
  if (m.volumeVsAvg7Pct != null) {
    const p = m.volumeVsAvg7Pct;
    const value = `${p > 0 ? '+' : p < 0 ? '−' : ''}${fmtInt(Math.abs(p))}%`;
    if (value.length <= 5) cells.push({ label: 'Velocidad', value, hintHtml: 'frente al promedio de 7 días' });
    else velocityNote = `Velocidad: ${frontStrong(value)} frente al promedio de 7 días`;
  }

  // El día previo, para leer el salto. Las dos lecturas salen del mismo día
  // (la del indicador «hace 24 h» es la del cierre del día anterior).
  const prevDay: string[] = [];
  if (m.crisisRiskScore24hAgo != null) prevDay.push(`indicador en ${frontStrong(fmtPct(m.crisisRiskScore24hAgo))}`);
  if (v.prevDayTotal != null) {
    const neg = v.prevDayNegative ?? 0;
    prevDay.push(`${frontStrong(fmtInt(v.prevDayTotal))} ${plural(v.prevDayTotal, 'mención', 'menciones')}, ${frontStrong(fmtInt(neg))} ${plural(neg, 'negativa', 'negativas')}`);
  }

  // Aviso por un día ya cerrado: se explica antes que cualquier cifra, para
  // que nadie lea «40 %» como el estado de este momento.
  const closedDay = data.triggerDayClosed
    ? frontProse(`<strong>Este aviso es por el ${esc(data.triggerDayLabel)}, un día ya cerrado.</strong> Ese día terminó sobre el umbral con menciones que llegaron después de medianoche, por eso el correo sale a la mañana siguiente. Las cifras son las del día completo.`, { size: 15 })
    : '';

  return {
    html: `${closedDay}
              ${closedDay ? '<div style="margin-top:14px;">' : '<div>'}${frontRuled(frontFigures(cells, { size: cells.length > 3 ? 28 : 34 }))}</div>
              ${frontNote([velocityNote, prevDay.length ? `Día previo: ${prevDay.join(' · ')}` : ''].filter(Boolean).join(' · '), { top: 10 })}`,
    gap: 22,
  };
}

/** «↑ 9 puntos» / «↓ 22 puntos» / «sin cambio». Que el indicador o la proporción negativa suban es lo malo. */
function ptsChange(cur: number, prev: number): string {
  const d = Math.round(cur * 100) - Math.round(prev * 100);
  if (d === 0) return faded('sin cambio');
  return `<span style="font-weight:700;color:${d > 0 ? F.negText : F.posText};white-space:nowrap;">${d > 0 ? '↑' : '↓'} ${Math.abs(d)} ${plural(Math.abs(d), 'punto', 'puntos')}</span>`;
}

/** «27 más» / «15 menos» / «sin cambio», en gris: el volumen cambia sin que eso sea bueno o malo. */
function countChange(cur: number, prev: number): string {
  const d = cur - prev;
  if (d === 0) return faded('sin cambio');
  return faded(`${fmtInt(Math.abs(d))} ${d > 0 ? 'más' : 'menos'}`);
}

function negShare(r: CrisisEpisodeReading): number {
  return r.totalMentions > 0 ? r.negativeCount / r.totalMentions : 0;
}

/**
 * Reaviso: desde cuándo está abierto el episodio y qué cambió desde el aviso
 * anterior. Las cifras de cada columna son las del día de ese aviso (parcial
 * a la hora en que salió), por eso la nota al pie nombra los dos días cuando
 * no coinciden.
 */
function episodeBlock(data: CrisisAlertRenderData): FrontBlock | null {
  const ep = data.episode;
  if (!ep) return null;
  const { previous: prev, current: cur } = ep;
  const now = (s: string) => `<strong style="color:${F.ink};white-space:nowrap;">${esc(s)}</strong>`;
  const table = frontTable(['Desde el aviso anterior', 'Ahora', 'Aviso anterior', 'Cambio'], [
    { labelHtml: 'Indicador de crisis', strong: true, cells: [now(fmtPct(cur.score)), faded(fmtPct(prev.score)), ptsChange(cur.score, prev.score)] },
    { labelHtml: 'Menciones del día', cells: [now(fmtInt(cur.totalMentions)), faded(fmtInt(prev.totalMentions)), countChange(cur.totalMentions, prev.totalMentions)] },
    { labelHtml: 'Negativas', cells: [now(fmtInt(cur.negativeCount)), faded(fmtInt(prev.negativeCount)), countChange(cur.negativeCount, prev.negativeCount)] },
    { labelHtml: 'Proporción negativa', cells: [now(fmtPct(negShare(cur))), faded(fmtPct(negShare(prev))), ptsChange(negShare(cur), negShare(prev))] },
  ], { firstWidth: '40%' });
  const peakIsNow = Math.round(ep.peak.score * 100) <= Math.round(cur.score * 100);
  const peak = peakIsNow
    ? 'Esta es la lectura más alta del episodio.'
    : `La lectura más alta del episodio fue ${fmtPct(ep.peak.score)} (${ep.peak.dayLabel}).`;
  const days = prev.dayLabel === cur.dayLabel
    ? `Las dos lecturas son del ${cur.dayLabel}, cada una a la hora de su aviso.`
    : `Cada lectura es la del día de su aviso: ${prev.dayLabel} y ${cur.dayLabel} (día en curso).`;
  return {
    html: `${frontSectionHead(`Episodio abierto · aviso n.º ${ep.alertNumber}`)}
              ${frontProse(`Abierto desde el <strong>${esc(ep.openedAtLabel)}</strong> (${esc(daysLabelEs(ep.daysOpen))}). El aviso anterior salió el ${esc(ep.previousAtLabel.replace(/\.$/, ''))}.`, { top: 12, size: 16 })}
              <div style="margin-top:14px;">${table}</div>
              ${frontNote(esc(`${peak} ${days}`), { top: 10 })}`,
    gap: 26,
  };
}

/**
 * Evolución del indicador: columnas grises y, en rojo, las de los días en o
 * sobre el umbral (que es el de la banda ALERTA) —aunque HOY la banda sea
 * normal, ese día sí cruzó—. Con menos de 2 puntos el bloque se oculta.
 */
function trendBlock(data: { scoreTrend?: Array<{ label: string; score: number }>; scoreThreshold?: number }): FrontBlock | null {
  const pts = (data.scoreTrend ?? []).slice(-14);
  if (pts.length < 2) return null;
  const thr = data.scoreThreshold ?? 40;
  const alt = `Indicador de crisis de los últimos ${pts.length} días (umbral ${thr}%): ` + pts.map((p) => `${p.label}: ${p.score}%`).join('; ');
  return {
    html: `${frontSectionHead(`Indicador de crisis · últimos ${pts.length} días`, { aside: `umbral ${thr}%` })}
              <div style="margin-top:14px;">${frontScoreColumns(pts, { threshold: thr, alt })}</div>
              ${frontNote(esc(`En rojo, los días en o sobre el umbral de ${thr}%.`), { top: 8 })}`,
    gap: 26,
  };
}

/** «Qué lo está empujando»: los motivos, cada uno con su titular. Sin titular, en lista. */
function driversBlock(data: CrisisAlertRenderData): FrontBlock | null {
  const stories: FrontStory[] = (data.editorial.drivers ?? []).slice(0, 3).map((d) => {
    const label = (d.label ?? '').trim().replace(/[.:]\s*$/, '');
    if (label) return { title: label, bodyHtml: esc((d.description ?? '').trim()) };
    // Sin rótulo: el titular puede venir entre <strong> al inicio del texto.
    const p = frontSplitStory(frontInline(d.description));
    return { title: p.title, bodyHtml: p.body };
  }).filter((s) => s.title || s.bodyHtml);
  if (!stories.length) return null;
  return {
    html: `${frontSectionHead('Qué lo está empujando')}
              ${frontStories(stories, { columns: 1 })}`,
    gap: 26,
    tail: 14,
  };
}

/** El cuerpo del editorial: qué pasó, qué se está diciendo y hacia dónde va. */
function bodyBlock(data: CrisisAlertRenderData, afterDrivers: boolean): FrontBlock | null {
  const paragraphs = (data.editorial.bodyParagraphsHtml ?? []).filter(nonEmpty).slice(0, 4);
  if (!paragraphs.length) return null;
  const prose = paragraphs.map((p, i) => frontProse(frontInline(p), { top: i === 0 ? 0 : 12 })).join('\n              ');
  // Tras los motivos, un filete fino separa las notas cortas del texto corrido.
  return {
    html: afterDrivers
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-top:1px solid ${F.line};padding-top:16px;">
              ${prose}
              </td></tr></table>`
      : prose,
    gap: afterDrivers ? 14 : 24,
  };
}

/** Voces representativas: cada una como cita, con su atribución. */
function voicesBlock(data: CrisisAlertRenderData, rule: 'thin' | 'none'): FrontBlock | null {
  const voices = (data.editorial.representativeVoices ?? []).filter((v) => v && nonEmpty(v.quote)).slice(0, 3);
  if (!voices.length) return null;
  const rows = voices.map((v, i) => {
    return `<tr><td style="padding:14px 0;${i < voices.length - 1 ? `border-bottom:1px solid ${F.line};` : ''}">
                  ${frontQuote({ textHtml: `«${esc(frontUnquote(v.quote))}»`, sourceHtml: esc((v.attribution ?? '').trim()) })}
                </td></tr>`;
  }).join('\n                ');
  return {
    html: `${frontSectionHead('Voces representativas', { rule })}
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                ${rows}
              </table>`,
    gap: 28,
    tail: 14,
  };
}

/** «Quién lo está diciendo»: las menciones más relevantes, con su enlace. Sin menciones, no hay bloque. */
function sourcesBlock(data: CrisisAlertRenderData, rule: 'thin' | 'none'): FrontBlock | null {
  const items = (data.highlightedMentions ?? []).slice(0, 6);
  if (!items.length) return null;
  return {
    html: `${frontSectionHead('Quién lo está diciendo', { rule, aside: 'enlaces y fuentes' })}
              ${frontMentions(items.map((m) => ({
                source: m.sourceLabel,
                // La red solo si añade algo al nombre de la fuente («Facebook · Facebook» sobra).
                meta: [m.networkLabel && !m.sourceLabel.toLowerCase().includes(m.networkLabel.trim().toLowerCase()) ? m.networkLabel : null, m.publishedAtLabel],
                aside: m.engagementLabel,
                text: m.snippet,
                url: m.url,
                imageUrl: m.imageUrl,
              })))}`,
    gap: 28,
    tail: 12,
  };
}

// ------------------------------------------------------------
// Render principal
// ------------------------------------------------------------

export function renderCrisisAlertHtml(data: CrisisAlertRenderData): string {
  const scoreStr = formatMetric('crisis', data.metrics.crisisRiskScore).value || '—';
  const headline = (data.editorial.headline ?? '').trim() || `Riesgo de crisis ${scoreStr}`;
  const lede = (data.editorial.lede ?? '').trim();
  const hasAttention = nonEmpty(data.attention);
  const closing = (data.editorial.closing ?? '').trim();

  const kicker = [
    data.episode ? `Detección de crisis · reaviso n.º ${data.episode.alertNumber}` : 'Detección de crisis',
    `${data.triggerDayLabel}${data.triggerDayClosed ? ' (día cerrado)' : ''}`,
  ].join(' · ');

  const drivers = driversBlock(data);
  const voices = voicesBlock(data, hasAttention ? 'none' : 'thin');
  const contentRows = frontFlow([
    {
      html: `${frontKicker(kicker)}
              ${frontHeadline(headline)}
              ${frontDeck(esc(lede))}`,
      gap: 26,
    },
    { html: frontPhoto(data.heroImageUrl ? { url: data.heroImageUrl, alt: headline, caption: data.heroImageCaption } : null), gap: 20 },
    figuresBlock(data),
    episodeBlock(data),
    trendBlock(data),
    drivers,
    bodyBlock(data, Boolean(drivers)),
    { html: frontAttention(hasAttention ? data.attention : null), gap: 28 },
    voices,
    // Sin filete cuando arriba está el recuadro de atención, que ya cierra con uno.
    sourcesBlock(data, hasAttention && !voices ? 'none' : 'thin'),
    { html: frontProse(closing ? esc(closing) : '', { runIn: 'El contexto.' }), gap: 24 },
    { html: frontAction(data.dashboardUrl, 'Abrir la vista de crisis'), gap: 28 },
  ]);

  return frontDocument({
    title: `${RADAR_BRAND.full} · ${bandLabelEs(data.band)} · ${data.agencyShortName} · ${data.triggerDayLabel}`,
    // El asunto lleva el indicador y el titular; la vista previa sigue con la bajada.
    preheader: lede || `${bandLabelEs(data.band)} · riesgo de crisis ${scoreStr} · ${fmtInt(data.volume.totalMentions)} menciones, ${fmtPct(data.volume.negativeShare)} negativas`,
    kind: 'crisis',
    editionLabel: bandEdition(data.band),
    state: bandState(data.band),
    agency: frontAgency(data.agencyName),
    dateLabel: data.detectedAtLabel,
    contentRows,
  });
}

// ------------------------------------------------------------
// Correo de cierre del episodio (COR-02)
// ------------------------------------------------------------

/**
 * Por qué se cerró, en una oración. El episodio cierra cuando el último día
 * completo dejó de cumplir la regla: casi siempre porque el índice bajó del
 * umbral; a veces el índice sigue arriba pero la severidad cayó bajo su mínimo.
 */
export function crisisCloseReason(data: Pick<CrisisCloseRenderData, 'closedDay' | 'threshold' | 'severityMin'>): string {
  const c = data.closedDay;
  const thr = fmtPct(data.threshold);
  if (c.score == null) {
    return `El ${c.dayLabel} no hubo conversación suficiente para calcular el índice (${fmtInt(c.totalMentions)} ${plural(c.totalMentions, 'mención', 'menciones')}).`;
  }
  if (Math.round(c.score * 100) < Math.round(data.threshold * 100)) {
    return `El ${c.dayLabel} cerró con el riesgo de crisis en ${fmtPct(c.score)}, bajo el umbral de ${thr}.`;
  }
  return `El ${c.dayLabel} cerró con el riesgo de crisis en ${fmtPct(c.score)}, pero con la severidad en ${fmtPct(c.severity)}, bajo el mínimo de ${fmtPct(data.severityMin)} que exige la regla.`;
}

export function crisisCloseHeadline(): string {
  return 'El episodio de crisis se cerró';
}

/**
 * Correo de cierre: sale una vez, cuando el último día completo terminó bajo
 * el umbral. No lleva texto de modelo: todo son cifras guardadas del episodio.
 */
export function renderCrisisCloseHtml(data: CrisisCloseRenderData): string {
  const c = data.closedDay;
  const reason = crisisCloseReason(data);
  const avisos = data.alertsSent === 1 ? '1 aviso' : `${data.alertsSent} avisos`;
  const share = c.totalMentions > 0 ? c.negativeCount / c.totalMentions : 0;
  const deck = `${reason} Estuvo abierto ${daysLabelEs(data.daysOpen)} y tuvo ${avisos}.`;

  const cells: FrontFigure[] = [
    { label: `Cierre del ${c.dayLabel}`, value: c.score == null ? '—' : fmtPct(c.score), hintHtml: esc(`umbral ${fmtPct(data.threshold)}`) },
    // El rojo es el dato: esa lectura sí estuvo sobre el umbral.
    { label: 'Lectura más alta', value: fmtPct(data.peak.score), valueColor: F.neg, hintHtml: esc(data.peak.dayLabel) },
    { label: 'Duración', value: daysLabelEs(data.daysOpen), hintHtml: esc(avisos) },
  ];
  const volume = `${esc(c.dayLabel)}: ${frontStrong(fmtInt(c.totalMentions))} ${plural(c.totalMentions, 'mención', 'menciones')}, ${frontStrong(fmtInt(c.negativeCount))} ${plural(c.negativeCount, 'negativa', 'negativas')} (${esc(fmtPct(share))})`;
  const firstHeadline = (data.firstHeadline ?? '').trim();

  const contentRows = frontFlow([
    {
      html: `${frontKicker('Detección de crisis · cierre del episodio')}
              ${frontHeadline(crisisCloseHeadline())}
              ${frontDeck(esc(deck))}`,
      gap: 26,
    },
    {
      html: `${frontRuled(frontFigures(cells, { size: 34 }))}
              ${frontNote(volume, { top: 10 })}`,
      gap: 22,
    },
    {
      html: frontProse(firstHeadline ? `Se abrió el ${esc(data.openedAtLabel)} con este aviso: «${esc(firstHeadline)}».` : '', { runIn: 'El episodio.' }),
      gap: 22,
    },
    trendBlock({ scoreTrend: data.scoreTrend, scoreThreshold: Math.round(data.threshold * 100) }),
    {
      html: frontProse('Este es el último correo del episodio. Si el índice vuelve a cruzar el umbral se abre un episodio nuevo y llega un primer aviso.', { runIn: 'Qué sigue.' }),
      gap: 24,
    },
    { html: frontAction(data.dashboardUrl, 'Abrir la vista de crisis'), gap: 28 },
  ]);

  return frontDocument({
    title: `${RADAR_BRAND.full} · Episodio cerrado · ${data.agencyShortName} · ${c.dayLabel}`,
    preheader: deck,
    kind: 'crisis',
    editionLabel: 'Episodio cerrado',
    // Sin estado: ya no es de alarma, así que la franja va en tinta y no en rojo.
    state: null,
    agency: frontAgency(data.agencyName),
    dateLabel: data.closedAtLabel,
    contentRows,
  });
}
