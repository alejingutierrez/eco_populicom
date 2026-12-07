/**
 * Piezas complementarias del cromo «Primera plana» (dic 2026): lo que
 * necesitan el Semanal, la Alerta y la Crisis y no está en `frontpage.ts`.
 *
 *  - `frontFlow`: apila bloques con el aire correcto entre uno y otro.
 *  - `frontCaption`, `frontRuled` y `frontAction`: rótulo de una gráfica con
 *    su leyenda, recuadro entre filetes y botón de acción.
 *  - `frontPairedColumns`: columnas pareadas (semana anterior en gris, esta en
 *    tinta) para el ritmo diario.
 *  - `frontScoreColumns`: un índice día a día contra su umbral (en rojo los
 *    días en o sobre el umbral).
 *  - `frontGauge`: medidor horizontal con la marca del umbral.
 *  - `frontMentions` y `frontMentionQuote`: lista de menciones y cita de una
 *    mención, las dos con miniatura opcional.
 *  - `frontTableM`: `frontTable` con columnas que se ocultan en el teléfono.
 *  - `frontChange`, `frontSplitStory`, `frontInline`, `frontUnquote`,
 *    `frontAgency`: texto.
 *
 * Mismas reglas que el kit: solo tablas y estilos en línea (Outlook de
 * escritorio no soporta flexbox ni grid), `bgcolor` + `background-color` en
 * toda celda de color, alturas con el atributo `height`, mayúsculas en código
 * y toda imagen opcional. Los parámetros `…Html` llegan ya saneados; todo lo
 * demás se escapa aquí.
 */

import type { DeltaDisplay } from '../format/metrics-display';
import { esc, fmtInt } from './chrome';
import { splitLeadStrong } from './editorial';
import {
  FRONT as F,
  FONT_LABEL,
  FONT_SERIF,
  frontDeltaText,
  frontQuote,
  frontRow,
  frontSwatch,
  frontToneHex,
} from './frontpage';

const stripTags = (s: string) => s.replace(/<[^>]+>/g, '');

// ------------------------------------------------------------
// Texto
// ------------------------------------------------------------

/**
 * HTML en línea de una fuente que no controlamos (el resumen de una mención,
 * un texto armado por un lambda, la salida de un modelo): deja pasar solo
 * <strong>, <em>, <b>, <i> y <br>, y escapa lo demás. Respeta las entidades
 * que ya vengan escritas (no escapa dos veces).
 */
export function frontInline(html: string | null | undefined): string {
  return (html ?? '')
    .replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/&lt;(\/?)(strong|em|b|i)&gt;/gi, '<$1$2>')
    .replace(/&lt;br\s*\/?&gt;/gi, '<br>');
}

/**
 * `splitLeadStrong` con una guarda: el `<strong>` inicial solo es un titular
 * si después empieza una oración nueva. «<strong>Incentivos</strong> pasó de
 * 24 a 67…» (texto legacy: el `<strong>` es énfasis sobre el sujeto) se queda
 * como texto corrido, sin partir.
 */
export function frontSplitStory(html: string | null | undefined): { title: string | null; body: string } {
  const p = splitLeadStrong(html);
  if (!p.title) return p;
  const first = stripTags(p.body).trim().charAt(0);
  const continues = first !== '' && first === first.toLocaleLowerCase('es') && first !== first.toLocaleUpperCase('es');
  return continues ? { title: null, body: (html ?? '').trim() } : p;
}

/**
 * Variación para una celda de tabla: «↑ 37%», «15 menos», «nuevo», o una raya
 * si no hay base de comparación. Hereda el tamaño de la celda. `color` fija el
 * tono (gris para lo que no se juzga: el total, el neutral, un tópico).
 */
export function frontChange(dd: DeltaDisplay | null | undefined, color?: string): string {
  const dash = `<span style="color:${F.muted};">—</span>`;
  if (!dd) return dash;
  // `frontDeltaText` ya devuelve «nuevo» tal cual (antes no había nada): sin flecha ni «más».
  const text = frontDeltaText(dd);
  if (!text) return dash;
  const c = color ?? frontToneHex(dd.tone);
  return `<span style="font-weight:${c === F.muted ? 400 : 700};color:${c};white-space:nowrap;">${esc(text)}</span>`;
}

/**
 * Texto que va a ir entre comillas («…»): si YA viene envuelto entero en un
 * par de comillas, se le quitan para no entrecomillar dos veces. Unas comillas
 * de dentro («…respondió «hay que ser feliz»») no se tocan.
 */
export function frontUnquote(text: string | null | undefined): string {
  const t = (text ?? '').trim();
  const m = t.match(/^[«"“]([\s\S]*)[»"”]$/);
  return m && !/[«»"“”]/.test(m[1]) ? m[1].trim() : t;
}

/**
 * La agencia para la franja de edición (`frontDocument({ agency })`), con un
 * respiro fijo a cada lado. La franja no deja margen entre sus tres celdas:
 * con un nombre largo que cabe justo («DEPARTAMENTO DE DESARROLLO ECONÓMICO Y
 * COMERCIO» junto a una fecha con hora) los tres rótulos quedaban pegados.
 */
export function frontAgency(name: string): string {
  const gap = '\u00A0\u00A0\u00A0';
  return `${gap}${(name ?? '').trim()}${gap}`;
}

/** Leyenda de series: cuadro de color + rótulo, en una línea. */
export function frontLegend(items: Array<{ color: string; label: string }>): string {
  return items
    .map((it) => `<span style="white-space:nowrap;">${frontSwatch(it.color)}${esc(it.label)}</span>`)
    .join(' &nbsp;&nbsp; ');
}

// ------------------------------------------------------------
// Flujo, rótulos y acción
// ------------------------------------------------------------

export interface FrontBlock {
  /** Contenido de la fila, sin el `<tr>` (lo que iría dentro de `frontRow`). */
  html: string;
  /** Aire sobre el bloque, en px, contado desde el contenido anterior. Por defecto 28. */
  gap?: number;
  /**
   * Aire que el bloque ya trae al final (el relleno de su último ítem). Se
   * descuenta del `gap` del bloque siguiente para que la separación a la
   * vista sea la pedida.
   */
  tail?: number;
}

/**
 * Apila bloques como filas del papel. Los bloques vacíos se saltan y el aire
 * se ajusta solo, así un bloque opcional que falta no deja un hueco doble.
 */
export function frontFlow(blocks: Array<FrontBlock | null | undefined | false>): string {
  const rows: string[] = [];
  let prevTail = 0;
  for (const b of blocks) {
    if (!b || !b.html || !b.html.trim()) continue;
    rows.push(frontRow(b.html, { top: Math.max(0, (b.gap ?? 28) - prevTail) }));
    prevTail = b.tail ?? 0;
  }
  return rows.join('\n');
}

/** Rótulo chico sobre una gráfica, con su leyenda (HTML) a la derecha. */
export function frontCaption(text: string, asideHtml?: string): string {
  const cell = `font-family:${FONT_LABEL};font-size:11.5px;line-height:1.3;color:${F.muted};`;
  const aside = asideHtml ? `<td align="right" valign="baseline" style="${cell}">${asideHtml}</td>` : '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="left" valign="baseline" style="${cell}">${esc(text)}</td>${aside}
                </tr>
              </table>`;
}

/** Recuadro entre filetes de tinta (la franja de cifras de una alerta). Vacío → nada. */
export function frontRuled(inner: string): string {
  if (!inner || !inner.trim()) return '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="border-top:1px solid ${F.ink};border-bottom:1px solid ${F.ink};padding:14px 0;">
                    ${inner}
                  </td>
                </tr>
              </table>`;
}

/**
 * Botón de acción como `frontCta`, con el dominio oculto en el teléfono: ahí
 * un rótulo largo («Abrir la semana en el dashboard») necesita el ancho
 * completo para no partirse en dos líneas contra el dominio.
 */
export function frontAction(url: string, text: string, domain = 'citizenecho.com'): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="left" valign="middle">
                    <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td bgcolor="${F.ink}" style="background:${F.ink};background-color:${F.ink};">
                          <a href="${esc(url)}" target="_blank" style="display:inline-block;padding:14px 20px;font-family:${FONT_LABEL};font-size:12.5px;font-weight:700;letter-spacing:0.1em;line-height:1.2;color:#FFFFFF;text-decoration:none;">${esc(text.toLocaleUpperCase('es'))}</a>
                        </td>
                      </tr>
                    </table>
                  </td>
                  <td class="hide-m" align="right" valign="middle" style="font-family:${FONT_LABEL};font-size:12.5px;color:${F.muted};">${esc(domain)}</td>
                </tr>
              </table>`;
}

// ------------------------------------------------------------
// Gráficas con tablas
// ------------------------------------------------------------

/** Celda de color de alto fijo: lo único que Outlook de escritorio respeta. */
function barCell(h: number, color: string): string {
  return `<tr><td height="${h}" bgcolor="${color}" style="height:${h}px;background:${color};background-color:${color};font-size:0;line-height:0;">&nbsp;</td></tr>`;
}

function baseline(colspan: number): string {
  return `<tr><td colspan="${colspan}" height="1" bgcolor="${F.ink}" style="height:1px;background:${F.ink};background-color:${F.ink};font-size:0;line-height:0;padding:0;">&nbsp;</td></tr>`;
}

export interface FrontPairedDatum {
  label: string;
  /** Periodo actual (tinta). */
  cur: number;
  /** Periodo de comparación (gris). */
  prev: number;
}

/**
 * Columnas pareadas: por día, la semana anterior (gris) junto a esta (tinta),
 * con el total de esta semana arriba. Misma técnica de tablas que
 * `frontColumns`.
 */
export function frontPairedColumns(data: FrontPairedDatum[], opts: { height?: number; alt: string }): string {
  if (!data.length) return '';
  const H = opts.height ?? 78;
  const max = Math.max(1, ...data.flatMap((d) => [d.cur, d.prev]));
  const colW = `${(100 / data.length).toFixed(2)}%`;
  const bar = (value: number, color: string, side: 'l' | 'r') => {
    const v = Math.max(0, value);
    const h = v > 0 ? Math.max(2, Math.round((v / max) * H)) : 1;
    const pad = side === 'l' ? '0 1px 0 0' : '0 0 0 1px';
    return `<td width="50%" valign="bottom" style="padding:${pad};"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${barCell(h, v > 0 ? color : F.line)}</table></td>`;
  };
  const cols = data.map((d) => `<td width="${colW}" valign="bottom" align="center" style="padding:0 5px;">
                    <div style="font-family:${FONT_LABEL};font-size:11px;font-weight:700;line-height:1;color:${F.ink};margin-bottom:4px;">${esc(fmtInt(Math.max(0, d.cur)))}</div>
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${bar(d.prev, F.bar, 'l')}${bar(d.cur, F.ink, 'r')}</tr></table>
                  </td>`).join('\n                  ');
  const labels = data.map((d) => `<td width="${colW}" align="center" style="padding:5px 2px 0 2px;font-family:${FONT_LABEL};font-size:11px;line-height:1.2;color:${F.muted};white-space:nowrap;">${esc(d.label)}</td>`).join('');
  return `<table role="img" aria-label="${esc(opts.alt)}" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed;">
                <tr>
                  ${cols}
                </tr>
                ${baseline(data.length)}
                <tr>${labels}</tr>
              </table>`;
}

export interface FrontScorePoint {
  label: string;
  /** Valor del día en la escala pública (0–100). */
  score: number;
}

/**
 * Un índice día a día contra su umbral: columnas grises, y en rojo las de los
 * días en o sobre el umbral (aunque hoy ya no lo esté, ese día sí cruzó). Solo
 * llevan cifra los días que cruzan y el último; las fechas, el primero y el
 * último, para que 14 días quepan en el teléfono.
 */
export function frontScoreColumns(points: FrontScorePoint[], opts: { threshold: number; height?: number; alt: string }): string {
  const pts = points.filter((p) => p && Number.isFinite(p.score));
  if (!pts.length) return '';
  const H = opts.height ?? 84;
  const max = Math.max(1, opts.threshold, ...pts.map((p) => p.score));
  const last = pts.length - 1;
  const colW = `${(100 / pts.length).toFixed(2)}%`;
  const cols = pts.map((p, i) => {
    const score = Math.max(0, p.score);
    const over = score >= opts.threshold;
    const h = score > 0 ? Math.max(2, Math.round((score / max) * H)) : 1;
    const color = score <= 0 ? F.line : over ? F.neg : i === last ? F.barStrong : F.bar;
    const value = over || i === last
      ? `<div style="font-family:${FONT_LABEL};font-size:10.5px;font-weight:700;line-height:1;color:${over ? F.negText : F.ink};margin-bottom:4px;white-space:nowrap;">${Math.round(score)}%</div>`
      : '';
    return `<td width="${colW}" valign="bottom" align="center" style="padding:0 2px;">
                    ${value}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${barCell(h, color)}</table>
                  </td>`;
  }).join('\n                  ');
  const lbl = (text: string, align: 'left' | 'right', span: number) =>
    `<td colspan="${span}" align="${align}" style="padding:5px 0 0 0;font-family:${FONT_LABEL};font-size:11px;font-weight:${align === 'right' ? 700 : 400};line-height:1.2;color:${align === 'right' ? F.ink : F.muted};white-space:nowrap;">${esc(text)}</td>`;
  const half = Math.ceil(pts.length / 2);
  const labels = pts.length === 1
    ? lbl(pts[0].label, 'right', 1)
    : `${lbl(pts[0].label, 'left', half)}${lbl(pts[last].label, 'right', pts.length - half)}`;
  return `<table role="img" aria-label="${esc(opts.alt)}" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed;">
                <tr>
                  ${cols}
                </tr>
                ${baseline(pts.length)}
                <tr>${labels}</tr>
              </table>`;
}

export interface FrontGaugeData {
  /** Posición del valor en la escala, de 0 a 1. */
  fraction: number;
  /** Posición del umbral en la escala, de 0 a 1. */
  thresholdFraction: number;
  /** Extremos de la escala («0%», «100%»). */
  scaleStart: string;
  scaleEnd: string;
  /** Rótulo bajo la marca («umbral 40%»). */
  thresholdLabel: string;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/**
 * Medidor horizontal: la barra se llena hasta el valor y una marca de tinta
 * señala el umbral y baja hasta su rótulo. Outlook no posiciona en absoluto,
 * así que la marca es una celda de 2 px en su lugar dentro de la fila.
 */
export function frontGauge(g: FrontGaugeData, opts: { color?: string; alt?: string } = {}): string {
  const pct = Math.round(clamp01(g.fraction) * 100);
  const thr = Math.round(clamp01(g.thresholdFraction) * 100);
  const fill = opts.color ?? F.warn;
  const BAR = 12;
  const DROP = 6;
  const lo = Math.min(pct, thr);
  const hi = Math.max(pct, thr);
  const left = [{ w: lo, c: fill }, { w: thr - lo, c: F.line }].filter((s) => s.w > 0);
  const right = [{ w: hi - thr, c: fill }, { w: 100 - hi, c: F.line }].filter((s) => s.w > 0);
  // La última celda de color va sin ancho: absorbe los 2 px de la marca.
  const flexible = right.length ? right[right.length - 1] : left[left.length - 1];
  const seg = (s: { w: number; c: string }) =>
    `<td${s === flexible ? '' : ` width="${s.w}%"`} height="${BAR}" bgcolor="${s.c}" style="height:${BAR}px;background:${s.c};background-color:${s.c};font-size:0;line-height:0;">&nbsp;</td>`;
  const tick = `<td width="2" rowspan="2" bgcolor="${F.ink}" style="width:2px;background:${F.ink};background-color:${F.ink};font-size:0;line-height:0;">&nbsp;</td>`;
  const gap = (n: number) => (n > 0 ? `<td colspan="${n}" height="${DROP}" style="height:${DROP}px;font-size:0;line-height:0;">&nbsp;</td>` : '');
  const cell = `font-family:${FONT_LABEL};font-size:11px;line-height:1.3;white-space:nowrap;`;
  const start = `<span style="color:${F.muted};">${esc(g.scaleStart)}</span>`;
  const mark = `<strong style="color:${F.ink};">${esc(g.thresholdLabel)}</strong>`;
  const end = `<td align="right" valign="top" style="${cell}color:${F.muted};padding-left:8px;">${esc(g.scaleEnd)}</td>`;
  // El rótulo del umbral arranca en la marca; si la marca está muy a la derecha, termina en ella.
  const labels = thr <= 60
    ? `<td align="left" valign="top" width="${Math.max(thr, 1)}%" style="${cell}">${start}</td>
                  <td align="left" valign="top" style="${cell}">${mark}</td>
                  ${end}`
    : `<td valign="top" width="${thr}%" style="padding:0;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
                      <td align="left" valign="top" style="${cell}">${start}</td>
                      <td align="right" valign="top" style="${cell}">${mark}</td>
                    </tr></table>
                  </td>
                  ${end}`;
  return `<table role="img" aria-label="${esc(opts.alt ?? g.thresholdLabel)}" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed;">
                <tr>${left.map(seg).join('')}${tick}${right.map(seg).join('')}</tr>
                <tr>${gap(left.length)}${gap(right.length)}</tr>
              </table>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:3px;">
                <tr>
                  ${labels}
                </tr>
              </table>`;
}

// ------------------------------------------------------------
// Menciones
// ------------------------------------------------------------

type Tone = 'negative' | 'neutral' | 'positive';

const TONE: Record<Tone, { word: string; color: string; text: string }> = {
  negative: { word: 'negativo', color: F.neg, text: F.negText },
  neutral: { word: 'neutral', color: F.neu, text: F.text2 },
  positive: { word: 'positivo', color: F.pos, text: F.posText },
};

/**
 * Miniatura cuadrada de una mención, a la derecha del texto (así el texto de
 * todas las filas arranca en el mismo margen, tengan foto o no). Nunca va a
 * ancho completo: la media de redes suele ser chica y estirada sale borrosa.
 */
function thumbCell(url: string, size: number, top: number): string {
  const w = size + 16;
  return `<td valign="top" align="right" width="${w}" style="width:${w}px;padding:${top}px 0 0 16px;"><img src="${esc(url)}" alt="" width="${size}" height="${size}" style="display:block;width:${size}px;height:${size}px;object-fit:cover;border:0;outline:none;background:${F.photo};background-color:${F.photo};"></td>`;
}

/** «1,726 interacciones» → la cifra en tinta y el resto en gris. */
function leadNumberStrong(text: string): string {
  const m = text.trim().match(/^([\d.,]+)(\s+.*)$/);
  if (!m) return esc(text.trim());
  return `<strong style="color:${F.ink};">${esc(m[1])}</strong>${esc(m[2])}`;
}

export interface FrontMention {
  /** Medio o cuenta («NotiCel», «Jay Fonseca»). */
  source: string;
  /** Datos tras el medio, en orden (red, fecha). Texto plano; los vacíos se saltan. */
  meta?: Array<string | null | undefined>;
  /** Sentimiento de la mención: cuadro de color y palabra al final de la línea. */
  tone?: Tone | null;
  /** Dato a la derecha de la línea («1,726 interacciones»). */
  aside?: string | null;
  title?: string | null;
  text?: string | null;
  url?: string | null;
  linkLabel?: string;
  /** Miniatura opcional (foto del post o de la nota). */
  imageUrl?: string | null;
}

/**
 * Lista de menciones: quién y dónde en una línea a todo el ancho (con sus
 * interacciones a la derecha, alineadas entre filas), y debajo el título o el
 * extracto con su enlace y, si la hay, la miniatura a la derecha. Sin
 * miniatura, el texto ocupa el ancho completo (no queda hueco).
 */
export function frontMentions(items: FrontMention[]): string {
  const list = items.filter((m) => m && (m.source || m.title || m.text));
  if (!list.length) return '';
  return list.map((m, i) => {
    const border = i < list.length - 1 ? `border-bottom:1px solid ${F.line};` : '';
    const parts = [
      m.source ? `<strong style="color:${F.ink};">${esc(m.source)}</strong>` : '',
      ...(m.meta ?? []).filter((x): x is string => Boolean(x && x.trim())).map((x) => esc(x)),
      m.tone ? `<span style="color:${TONE[m.tone].text};white-space:nowrap;">${frontSwatch(TONE[m.tone].color)}${TONE[m.tone].word}</span>` : '',
    ].filter(Boolean);
    const line = `font-family:${FONT_LABEL};font-size:12.5px;line-height:1.4;color:${F.muted};`;
    const aside = m.aside && m.aside.trim()
      ? `<td class="stack stack-l" align="right" valign="top" style="${line}white-space:nowrap;padding-left:12px;">${leadNumberStrong(m.aside)}</td>`
      : '';
    const title = m.title && m.title.trim()
      ? `<div class="force-text-dark" style="font-family:${FONT_SERIF};font-size:17px;font-weight:700;line-height:1.25;color:${F.ink};">${esc(m.title.trim())}</div>`
      : '';
    const text = m.text && m.text.trim()
      ? `<div style="font-family:${FONT_SERIF};font-size:15px;line-height:1.5;color:${F.text};${title ? 'margin-top:4px;' : ''}">${esc(m.text.trim())}</div>`
      : '';
    const link = m.url
      ? `<div style="font-family:${FONT_LABEL};font-size:12.5px;font-weight:700;line-height:1.4;${title || text ? 'margin-top:6px;' : ''}"><a href="${esc(m.url)}" target="_blank" style="color:${F.ink};text-decoration:underline;">${esc(m.linkLabel ?? 'Ver la mención')}</a></div>`
      : '';
    const body = title || text || link || m.imageUrl
      ? `
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:5px;">
                      <tr>
                        <td valign="top">${title}${text}${link}</td>${m.imageUrl ? `
                        ${thumbCell(m.imageUrl, 72, 3)}` : ''}
                      </tr>
                    </table>`
      : '';
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td valign="top" style="padding:12px 0;${border}">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td class="${aside ? 'stack' : ''}" align="left" valign="top" style="${line}">${parts.join(' · ')}</td>${aside}
                      </tr>
                    </table>${body}
                  </td>
                </tr>
              </table>`;
  }).join('\n              ');
}

/**
 * La cita de una mención (`frontQuote`) con miniatura opcional a la derecha
 * del texto. La línea de fuente y el enlace van debajo, a todo el ancho.
 */
export function frontMentionQuote(q: { textHtml: string; sourceHtml: string; url?: string | null; linkLabel?: string; imageUrl?: string | null }): string {
  if (!q.imageUrl) return frontQuote(q);
  const link = q.url
    ? `<td align="right" valign="baseline" style="font-family:${FONT_LABEL};font-size:12.5px;font-weight:700;line-height:1.4;white-space:nowrap;"><a href="${esc(q.url)}" target="_blank" style="color:${F.ink};text-decoration:underline;">${esc(q.linkLabel ?? 'Ver la mención original')}</a></td>`
    : '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td valign="top" class="force-text-dark" style="font-family:${FONT_SERIF};font-size:19px;line-height:1.52;color:${F.text};">${q.textHtml}</td>
                  ${thumbCell(q.imageUrl, 72, 6)}
                </tr>
              </table>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:10px;">
                <tr>
                  <td align="left" valign="baseline" style="font-family:${FONT_LABEL};font-size:12.5px;line-height:1.4;color:${F.muted};">${q.sourceHtml}</td>${link}
                </tr>
              </table>`;
}

// ------------------------------------------------------------
// Tabla con columnas que se ocultan en el teléfono
// ------------------------------------------------------------

export interface FrontTableMRow {
  /** Primera celda: HTML (rótulo, o cuadro de color + rótulo). */
  labelHtml: string;
  /** Resto de celdas, alineadas a la derecha: HTML. */
  cells: string[];
  strong?: boolean;
}

/**
 * `frontTable` con dos añadidos: `hideOnMobile` oculta columnas en el teléfono
 * (índices contando la del rótulo como 0) y las cifras no se parten de línea.
 */
export function frontTableM(head: string[], rows: FrontTableMRow[], opts: { firstWidth?: string; hideOnMobile?: number[] } = {}): string {
  if (!rows.length) return '';
  const first = opts.firstWidth ?? '34%';
  const hidden = new Set(opts.hideOnMobile ?? []);
  const cls = (i: number) => (hidden.has(i) ? ' class="hide-m"' : '');
  const th = head.map((h, i) => `<td${cls(i)} align="${i === 0 ? 'left' : 'right'}"${i === 0 ? ` width="${first}"` : ''} style="padding:0 0 7px ${i === 0 ? 0 : 8}px;border-bottom:1px solid ${F.ink};font-family:${FONT_LABEL};font-size:11.5px;line-height:1.3;color:${F.muted};white-space:nowrap;">${esc(h)}</td>`).join('');
  const body = rows.map((r) => {
    const tds = r.cells.map((c, k) => `<td${cls(k + 1)} align="right" valign="top" style="padding:9px 0 9px 8px;border-bottom:1px solid ${F.line};font-family:${FONT_LABEL};font-size:13.5px;line-height:1.35;color:${F.text};white-space:nowrap;">${c}</td>`).join('');
    return `<tr><td align="left" valign="top" style="padding:9px 0;border-bottom:1px solid ${F.line};font-family:${FONT_LABEL};font-size:13.5px;font-weight:${r.strong ? 700 : 400};line-height:1.35;color:${F.ink};">${r.labelHtml}</td>${tds}</tr>`;
  }).join('\n                ');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>${th}</tr>
                ${body}
              </table>`;
}
