/**
 * Cromo «Primera plana» de los correos de Radar by Citizen Echo (dic 2026).
 *
 * El rediseño pone el TITULAR primero: el correo se lee como la portada de un
 * diario. Cabecera centrada («Radar · by Citizen Echo»), franja de edición
 * (tipo de correo · agencia · fecha), antetítulo, titular grande en serif,
 * bajada en cursiva y, debajo, los hechos. Las cifras van al final, en una
 * franja compacta: la prosa cuenta qué pasó y las tablas dicen cuánto.
 *
 * Decisiones que no son de gusto:
 *  - Georgia para titulares y texto: está instalada en macOS, iOS y Windows,
 *    así que el titular se ve igual en Gmail, Outlook y Apple Mail sin
 *    depender de fuentes web (que Gmail y Outlook descartan). Arial para
 *    rótulos y metadatos por la misma razón.
 *  - El cromo es tinta sobre papel. El color queda para el dato (negativo,
 *    positivo) y para el ESTADO del correo: ámbar en Alerta, rojo en Crisis,
 *    en la etiqueta de edición y el filete grueso de la franja.
 *  - Todo se dibuja con tablas y estilos en línea (Outlook de escritorio no
 *    soporta flexbox ni grid); las gráficas son tablas, no imágenes.
 *  - Las mayúsculas de los rótulos se aplican en código (`upper`), no con
 *    `text-transform`, que no todos los clientes respetan.
 *
 * Convención: los parámetros `…Html` llegan ya saneados (HTML en línea del
 * motor: <strong>, <em>); todo lo demás se escapa aquí.
 */

import type { DeltaDisplay, MetricTone } from '../format/metrics-display';
import { EMAIL_KIND_META, esc, type EmailKind } from './chrome';

// ------------------------------------------------------------
// Marca y tokens — hex sólidos (var(--*) no resuelve en correo)
// ------------------------------------------------------------

export const RADAR_BRAND = {
  /** Cabecera: la palabra grande. */
  name: 'Radar',
  /** Cabecera: la línea chica bajo el nombre. */
  byline: 'by Citizen Echo',
  /** Nombre completo: remitente, <title> y pie. */
  full: 'Radar by Citizen Echo',
} as const;

export const FRONT = {
  page: '#F2F3F5',
  paper: '#FFFFFF',
  /** Tinta: titulares, filetes y botón. */
  ink: '#121212',
  /** Texto corrido. */
  text: '#1F1F1F',
  /** Bajada y texto secundario. */
  text2: '#3A3A3A',
  /** Rótulos chicos, fuentes y notas. */
  muted: '#5F6368',
  /** Numerales decorativos grandes (3:1 sobre blanco a partir de 24 px). */
  numeral: '#808080',
  line: '#D9D9D9',
  photo: '#DCDDDF',

  // Dato — sentimiento
  neg: '#B42318',
  negText: '#9B1C12',
  neu: '#8A9099',
  pos: '#1B7F4B',
  posText: '#17693F',
  /** Barras de volumen (no es bueno ni malo) y la del último día. */
  bar: '#A9ADB3',
  barStrong: '#6F747B',

  // Estado del correo — solo Alerta y Crisis
  warn: '#A15C07',
  warnText: '#8A4E06',
} as const;

const F = FRONT;

export const FONT_SERIF = "Georgia,'Times New Roman',Times,serif";
export const FONT_LABEL = 'Arial,Helvetica,sans-serif';

/** Ancho del papel y márgenes laterales (en móvil pasan a 20 px con `.px`). */
export const FRONT_WIDTH = 640;
const PAD = 36;
export const FRONT_CONTENT_WIDTH = FRONT_WIDTH - PAD * 2;

export type FrontState = 'warn' | 'crisis';

const upper = (s: string) => s.toLocaleUpperCase('es');
const stateRule = (s: FrontState | null | undefined) => (s === 'crisis' ? F.neg : s === 'warn' ? F.warn : F.ink);
const stateText = (s: FrontState | null | undefined) => (s === 'crisis' ? F.negText : s === 'warn' ? F.warnText : F.ink);

const EDITION_LABEL: Record<EmailKind, string> = {
  daily: 'Diario',
  weekly: 'Semanal',
  alert: 'Alerta',
  crisis: 'Alerta de crisis',
  appointment: 'Nombramiento',
  welcome: 'Bienvenida',
};

// ------------------------------------------------------------
// Primitivas
// ------------------------------------------------------------

/** Rótulo en versalitas: antetítulos y cabezas de sección. */
function label(text: string, css = ''): string {
  return `<div style="font-family:${FONT_LABEL};font-size:11px;font-weight:700;letter-spacing:0.16em;line-height:1.3;color:${F.ink};${css}">${esc(upper(text))}</div>`;
}

/** Cuadro de color de una serie (leyendas y tonos). */
export function frontSwatch(color: string): string {
  return `<span style="display:inline-block;width:8px;height:8px;background:${color};background-color:${color};vertical-align:middle;margin-right:7px;font-size:0;line-height:0;">&nbsp;</span>`;
}

/** Tono del formato compartido → color de texto del cromo. */
export function frontToneHex(tone: MetricTone): string {
  switch (tone) {
    case 'neg': return F.negText;
    case 'pos': return F.posText;
    case 'warn': return F.warnText;
    case 'accent': return F.ink;
    default: return F.muted;
  }
}

/**
 * Variación en palabras de lector: «↓ 12 puntos», «↑ 37%», «15 menos». Toma el
 * `DeltaDisplay` del formato compartido (misma cifra que el dashboard) y le
 * quita el signo, que ya lo dice la flecha. Vacío sin base de comparación.
 *
 * `mode: 'metric'` fuerza la flecha (indicadores: «↑ 2», «↓ 12 puntos»). En
 * `'auto'` un valor sin % ni decimales se lee como diferencia de CONTEO
 * («15 menos»), que es como llegan los deltas de menciones con base chica.
 */
export function frontDeltaText(dd: DeltaDisplay | null | undefined, mode: 'auto' | 'metric' = 'auto'): string {
  if (!dd || !dd.hasBaseline || dd.value == null) return '';
  const raw = String(dd.value).trim();
  const bare = raw.replace(/^[+\-−–]\s*/, '');
  if (!/\d/.test(bare)) return bare; // «nuevo»
  if (dd.direction === 'flat') return 'sin cambio';
  const arrows = mode === 'metric' || /%|pts?\b|puntos?/.test(bare) || /[.,]\d/.test(bare);
  const words = bare.replace(/\bpts?\b/, /^1(\s|$)/.test(bare) ? 'punto' : 'puntos');
  if (dd.direction === 'up') return arrows ? `↑ ${words}` : `${words} más`;
  if (dd.direction === 'down') return arrows ? `↓ ${words}` : `${words} menos`;
  return words;
}

/** `frontDeltaText` con su color: el tono del delta, o el que se le pase. */
export function frontDelta(dd: DeltaDisplay | null | undefined, color?: string, mode: 'auto' | 'metric' = 'auto'): string {
  const t = frontDeltaText(dd, mode);
  if (!t || !dd) return '';
  const c = color ?? frontToneHex(dd.tone);
  const weight = c === F.muted ? 400 : 700;
  return `<span style="font-family:${FONT_LABEL};font-size:12px;font-weight:${weight};color:${c};white-space:nowrap;">${esc(t)}</span>`;
}

/**
 * Color de un delta de CONTEO de sentimiento: que el negativo suba es malo,
 * que el positivo suba es bueno; el neutral y el total no se juzgan.
 */
export function frontCountDeltaColor(sentiment: 'negative' | 'neutral' | 'positive' | 'total', dd: DeltaDisplay | null | undefined): string {
  if (!dd || dd.direction === 'flat' || dd.direction === 'none' || sentiment === 'neutral' || sentiment === 'total') return F.muted;
  const up = dd.direction === 'up';
  if (sentiment === 'negative') return up ? F.negText : F.posText;
  return up ? F.posText : F.negText;
}

// ------------------------------------------------------------
// Filas y bloques
// ------------------------------------------------------------

/** Una fila del papel. `top`/`bottom` en px; los laterales son los del papel. */
export function frontRow(inner: string, opts: { top?: number; bottom?: number } = {}): string {
  if (!inner || !inner.trim()) return '';
  return `
          <tr>
            <td class="px" style="padding:${opts.top ?? 0}px ${PAD}px ${opts.bottom ?? 0}px ${PAD}px;">
${inner}
            </td>
          </tr>`;
}

/** Antetítulo sobre el titular: «AYER · 6 DIC». */
export function frontKicker(text: string): string {
  return text.trim() ? label(text) : '';
}

/** Titular. El protagonista del correo. */
export function frontHeadline(text: string, opts: { size?: number } = {}): string {
  const size = opts.size ?? 40;
  return `<h1 class="h1 force-text-dark" style="margin:8px 0 0 0;font-family:${FONT_SERIF};font-size:${size}px;font-weight:700;letter-spacing:-0.014em;line-height:1.1;color:${F.ink};">${esc(text)}</h1>`;
}

/** Bajada en cursiva bajo el titular. */
export function frontDeck(html: string | null | undefined): string {
  const s = (html ?? '').trim();
  if (!s) return '';
  return `<p class="deck" style="margin:14px 0 0 0;font-family:${FONT_SERIF};font-size:19.5px;font-style:italic;line-height:1.42;color:${F.text2};">${s}</p>`;
}

/** Foto de la nota (opcional): sin URL no se emite nada. */
export function frontPhoto(img: { url: string; alt?: string | null; caption?: string | null } | null | undefined): string {
  if (!img || !img.url) return '';
  const caption = img.caption
    ? `<div style="font-family:${FONT_LABEL};font-size:11.5px;line-height:1.4;color:${F.muted};margin-top:7px;">${esc(img.caption)}</div>`
    : '';
  return `<img src="${esc(img.url)}" alt="${esc(img.alt ?? '')}" width="${FRONT_CONTENT_WIDTH}" style="display:block;width:100%;max-width:${FRONT_CONTENT_WIDTH}px;height:auto;border:0;outline:none;background:${F.photo};background-color:${F.photo};">${caption}`;
}

/** Párrafo de texto corrido. `runIn` es la entradilla en versalitas («El contexto.»). */
export function frontProse(html: string | null | undefined, opts: { runIn?: string; top?: number; size?: number } = {}): string {
  const s = (html ?? '').trim();
  if (!s) return '';
  const lead = opts.runIn
    ? `<span style="font-family:${FONT_LABEL};font-size:11.5px;font-weight:700;letter-spacing:0.12em;color:${F.ink};">${esc(upper(opts.runIn))}</span> `
    : '';
  return `<p class="force-text-dark" style="margin:${opts.top ?? 0}px 0 0 0;font-family:${FONT_SERIF};font-size:${opts.size ?? 17}px;line-height:1.6;color:${F.text};">${lead}${s}</p>`;
}

/**
 * Cabeza de sección: filete arriba y rótulo. `rule: 'thick'` abre un bloque
 * mayor (cifras, atención); `'none'` va sin filete (bajo la bajada).
 */
export function frontSectionHead(text: string, opts: { rule?: 'thin' | 'thick' | 'none'; aside?: string } = {}): string {
  const rule = opts.rule ?? 'thin';
  const border = rule === 'none' ? '' : `border-top:${rule === 'thick' ? 3 : 1}px solid ${F.ink};`;
  const pad = rule === 'none' ? '0' : '10px 0 0 0';
  const aside = opts.aside
    ? `<td class="stack stack-l" align="right" valign="baseline" style="${border}padding:${pad};font-family:${FONT_LABEL};font-size:11.5px;line-height:1.3;color:${F.muted};">${esc(opts.aside)}</td>`
    : '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td class="${opts.aside ? 'stack' : ''}" align="left" valign="baseline" style="${border}padding:${pad};">${label(text)}</td>${aside}
                </tr>
              </table>`;
}

export interface FrontStory {
  /** Titular del hecho; null → solo el texto. */
  title: string | null;
  bodyHtml: string;
  /** Línea de fuente bajo el texto (medios), si no va dentro del texto. */
  source?: string | null;
}

function storyCell(s: FrontStory, titleSize: number, bodySize: number): string {
  const title = s.title
    ? `<div class="force-text-dark" style="font-family:${FONT_SERIF};font-size:${titleSize}px;font-weight:700;letter-spacing:-0.006em;line-height:1.2;color:${F.ink};">${esc(s.title)}</div>`
    : '';
  const body = s.bodyHtml.trim()
    ? `<div style="font-family:${FONT_SERIF};font-size:${bodySize}px;line-height:1.55;color:${F.text};${title ? 'margin-top:6px;' : ''}">${s.bodyHtml}</div>`
    : '';
  const source = s.source
    ? `<div style="font-family:${FONT_LABEL};font-size:11.5px;line-height:1.4;color:${F.muted};margin-top:6px;">${esc(s.source)}</div>`
    : '';
  return `${title}${body}${source}`;
}

/**
 * Notas secundarias. `columns: 2` las pone de a dos, lado a lado, como en una
 * portada (en móvil se apilan); una impar al final ocupa el ancho completo.
 * `columns: 1` las apila con filete entre una y otra.
 */
export function frontStories(items: FrontStory[], opts: { columns?: 1 | 2 } = {}): string {
  const list = items.filter((s) => s && (s.title || s.bodyHtml.trim()));
  if (!list.length) return '';
  if ((opts.columns ?? 1) === 1) {
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                ${list.map((s, i) => `<tr><td style="padding:14px 0;${i < list.length - 1 ? `border-bottom:1px solid ${F.line};` : ''}">${storyCell(s, 21, 16)}</td></tr>`).join('\n                ')}
              </table>`;
  }
  const rows: string[] = [];
  for (let i = 0; i < list.length; i += 2) {
    const a = list[i];
    const b = list[i + 1];
    const top = i > 0 ? `border-top:1px solid ${F.line};padding-top:16px;` : '';
    const gap = i > 0 ? 'margin-top:16px;' : '';
    if (!b) {
      rows.push(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="${gap}"><tr><td style="${top}">${storyCell(a, 22, 15)}</td></tr></table>`);
      continue;
    }
    rows.push(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="${gap}">
                <tr>
                  <td class="stack" valign="top" width="50%" style="${top}padding-right:20px;border-right:1px solid ${F.line};">${storyCell(a, 22, 15)}</td>
                  <td class="stack stack-gap" valign="top" width="50%" style="${top}padding-left:20px;">${storyCell(b, 22, 15)}</td>
                </tr>
              </table>`);
  }
  return rows.join('\n              ');
}

/** «Atención prioritaria sugerida»: recuadro entre filetes. Vacío → nada. */
export function frontAttention(html: string | null | undefined, title = 'Atención prioritaria sugerida'): string {
  const s = (html ?? '').trim();
  if (!s) return '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="border-top:3px solid ${F.ink};border-bottom:1px solid ${F.ink};padding:14px 0 16px 0;">
                    ${label(title)}
                    <div class="force-text-dark" style="font-family:${FONT_SERIF};font-size:20px;line-height:1.4;color:${F.ink};margin-top:8px;">${s}</div>
                  </td>
                </tr>
              </table>`;
}

export interface FrontIssue {
  /** Tema del asunto («Salida de LUMA»). */
  title: string;
  /** Punto que sigue abierto; null si no lo hay. */
  question?: string | null;
  /** Líneas de dato bajo el texto (días abierto, etapa, voz). Texto plano. */
  lines?: string[];
}

/** Asuntos abiertos: numeral grande, tema, punto abierto y líneas de dato. */
export function frontIssues(items: FrontIssue[]): string {
  if (!items.length) return '';
  const rows = items.map((it, i) => {
    const border = i < items.length - 1 ? `border-bottom:1px solid ${F.line};` : '';
    const question = it.question
      ? `<div style="font-family:${FONT_SERIF};font-size:15px;line-height:1.45;color:${F.text};margin-top:4px;">${esc(it.question)}</div>`
      : '';
    const lines = (it.lines ?? []).filter(Boolean)
      .map((l) => `<div style="font-family:${FONT_LABEL};font-size:12px;line-height:1.5;color:${F.muted};">${esc(l)}</div>`).join('');
    return `<tr>
                  <td valign="top" width="52" style="width:52px;padding:14px 0;${border}font-family:${FONT_SERIF};font-size:34px;line-height:1;color:${F.numeral};">${String(i + 1).padStart(2, '0')}</td>
                  <td valign="top" style="padding:14px 0;${border}">
                    <div class="force-text-dark" style="font-family:${FONT_SERIF};font-size:20px;font-weight:700;line-height:1.2;color:${F.ink};">${esc(it.title)}</div>${question}
                    ${lines ? `<div style="margin-top:5px;">${lines}</div>` : ''}
                  </td>
                </tr>`;
  }).join('\n                ');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                ${rows}
              </table>`;
}

export interface FrontFigure {
  label: string;
  value: string;
  /** Color de la cifra: solo cuando el ESTADO lo pide (crisis sobre umbral). */
  valueColor?: string;
  /** Sufijo chico junto a la cifra (« / 10»). */
  suffix?: string;
  /** Línea bajo la cifra: delta (`frontDelta`) o una nota corta. HTML. */
  hintHtml?: string;
}

/**
 * Franja de cifras: de 2 a 4 celdas separadas por filetes verticales. Va en
 * tres filas (rótulos, cifras, apoyos) para que las cifras queden a la misma
 * altura aunque un rótulo ocupe dos líneas en el teléfono.
 */
export function frontFigures(cells: FrontFigure[], opts: { size?: number } = {}): string {
  const list = cells.filter(Boolean);
  if (!list.length) return '';
  const size = opts.size ?? 28;
  const n = list.length;
  const w = `${(100 / n).toFixed(2)}%`;
  const row = (valign: 'top' | 'bottom', render: (c: FrontFigure) => string) => `<tr>
                  ${list.map((c, i) => {
    const edge = i === 0 ? ' fig-first' : i === n - 1 ? ' fig-last' : '';
    const divider = i === n - 1 ? '' : `border-right:1px solid ${F.line};`;
    return `<td class="fig-c${edge}" valign="${valign}" width="${w}" style="padding:0 ${i === n - 1 ? 0 : 12}px 0 ${i === 0 ? 0 : 12}px;${divider}">${render(c)}</td>`;
  }).join('\n                  ')}
                </tr>`;
  const labels = row('bottom', (c) => `<div style="font-family:${FONT_LABEL};font-size:11.5px;line-height:1.3;color:${F.muted};">${esc(c.label)}</div>`);
  const values = row('top', (c) => {
    const suffix = c.suffix ? `<span style="font-size:${Math.round(size * 0.54)}px;font-weight:400;color:${F.muted};">${esc(c.suffix)}</span>` : '';
    return `<div class="fig-v" style="font-family:${FONT_SERIF};font-size:${size}px;font-weight:700;line-height:1.1;color:${c.valueColor ?? F.ink};margin-top:4px;white-space:nowrap;">${esc(c.value)}${suffix}</div>`;
  });
  const hints = list.some((c) => c.hintHtml)
    ? row('top', (c) => `<div style="font-family:${FONT_LABEL};font-size:12px;line-height:1.35;color:${F.muted};margin-top:4px;">${c.hintHtml || '&nbsp;'}</div>`)
    : '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed;">
                ${labels}
                ${values}
                ${hints}
              </table>`;
}

/** Nota chica en sans: nivel de negatividad, composición, cobertura. HTML. */
export function frontNote(html: string | null | undefined, opts: { top?: number } = {}): string {
  const s = (html ?? '').trim();
  if (!s) return '';
  return `<div style="font-family:${FONT_LABEL};font-size:12px;line-height:1.5;color:${F.muted};margin-top:${opts.top ?? 0}px;">${s}</div>`;
}

/** Cifra en tinta dentro de una `frontNote`. */
export function frontStrong(text: string): string {
  return `<strong style="color:${F.ink};">${esc(text)}</strong>`;
}

export interface FrontColumn {
  label: string;
  total: number;
  negative: number;
  /** Resalta el día (el último del periodo: «ayer»). */
  emphasis?: boolean;
}

/**
 * Columnas de la semana dibujadas con tablas: volumen en gris con la parte
 * negativa en rojo en la base, el total arriba. Cada segmento es una celda con
 * `height` + `bgcolor`, lo único que Outlook de escritorio respeta.
 */
export function frontColumns(data: FrontColumn[], opts: { height?: number; alt: string }): string {
  if (!data.length) return '';
  const H = opts.height ?? 78;
  const max = Math.max(1, ...data.map((d) => d.total));
  const colW = `${(100 / data.length).toFixed(2)}%`;
  const cell = (h: number, color: string) => `<tr><td height="${h}" bgcolor="${color}" style="height:${h}px;background:${color};background-color:${color};font-size:0;line-height:0;">&nbsp;</td></tr>`;
  const cols = data.map((d) => {
    const total = Math.max(0, d.total);
    const neg = Math.min(Math.max(0, d.negative), total);
    const full = total > 0 ? Math.max(2, Math.round((total / max) * H)) : 1;
    const negH = neg > 0 ? Math.min(full, Math.max(1, Math.round((neg / max) * H))) : 0;
    const restH = full - negH;
    const body = total > 0
      ? `${restH > 0 ? cell(restH, d.emphasis ? F.barStrong : F.bar) : ''}${negH > 0 ? cell(negH, F.neg) : ''}`
      : cell(1, F.line);
    return `<td width="${colW}" valign="bottom" align="center" style="padding:0 5px;">
                    <div style="font-family:${FONT_LABEL};font-size:11px;font-weight:${d.emphasis ? 700 : 400};line-height:1;color:${d.emphasis ? F.ink : F.muted};margin-bottom:4px;">${esc(String(total))}</div>
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${body}</table>
                  </td>`;
  }).join('\n                  ');
  const labels = data.map((d) => `<td width="${colW}" align="center" style="padding:5px 2px 0 2px;font-family:${FONT_LABEL};font-size:11px;font-weight:${d.emphasis ? 700 : 400};line-height:1.2;color:${d.emphasis ? F.ink : F.muted};white-space:nowrap;">${esc(d.label)}</td>`).join('');
  return `<table role="img" aria-label="${esc(opts.alt)}" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed;">
                <tr>
                  ${cols}
                </tr>
                <tr><td colspan="${data.length}" height="1" bgcolor="${F.ink}" style="height:1px;background:${F.ink};background-color:${F.ink};font-size:0;line-height:0;padding:0;">&nbsp;</td></tr>
                <tr>${labels}</tr>
              </table>`;
}

export interface FrontToneItem {
  tone: 'negative' | 'neutral' | 'positive';
  html: string;
}

const TONE: Record<FrontToneItem['tone'], { label: string; color: string; text: string }> = {
  negative: { label: 'Crítico', color: F.neg, text: F.negText },
  neutral: { label: 'Informativo', color: F.neu, text: F.text2 },
  positive: { label: 'Favorable', color: F.pos, text: F.posText },
};

/** «Lo que se dijo»: un ítem por hecho, rotulado por su tono. */
export function frontToneItems(items: FrontToneItem[]): string {
  const list = items.filter((x) => x && x.html && x.html.trim());
  if (!list.length) return '';
  const rows = list.map((it, i) => {
    const t = TONE[it.tone];
    const border = i < list.length - 1 ? `border-bottom:1px solid ${F.line};` : '';
    return `<tr>
                  <td style="padding:12px 0;${border}">
                    <div style="font-family:${FONT_LABEL};font-size:11px;font-weight:700;letter-spacing:0.1em;line-height:1.3;color:${t.text};">${frontSwatch(t.color)}${esc(upper(t.label))}</div>
                    <div class="force-text-dark" style="font-family:${FONT_SERIF};font-size:16px;line-height:1.52;color:${F.text};margin-top:5px;">${it.html}</div>
                  </td>
                </tr>`;
  }).join('\n                ');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                ${rows}
              </table>`;
}

export interface FrontPair {
  label: string;
  /** HTML ya armado (cifra, o texto con cuadro de color). */
  valueHtml: string;
  muted?: boolean;
}

function pairRows(rows: FrontPair[]): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                      ${rows.map((r) => `<tr>
                        <td align="left" valign="top" style="padding:9px 10px 9px 0;border-bottom:1px solid ${F.line};font-family:${FONT_LABEL};font-size:13px;line-height:1.35;color:${r.muted ? F.muted : F.text};">${esc(r.label)}</td>
                        <td align="right" valign="top" style="padding:9px 0;border-bottom:1px solid ${F.line};font-family:${FONT_LABEL};font-size:13px;font-weight:700;line-height:1.35;color:${r.muted ? F.muted : F.ink};">${r.valueHtml}</td>
                      </tr>`).join('\n                      ')}
                    </table>`;
}

/**
 * Lista de pares rótulo–valor (tópicos, atributos de una alerta). Con
 * `columns: 2` se reparte en dos columnas que en móvil se apilan.
 */
export function frontPairs(rows: FrontPair[], opts: { columns?: 1 | 2 } = {}): string {
  const list = rows.filter(Boolean);
  if (!list.length) return '';
  if ((opts.columns ?? 1) === 1 || list.length < 2) {
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-top:1px solid ${F.line};">${pairRows(list)}</td></tr></table>`;
  }
  const half = Math.ceil(list.length / 2);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td class="stack" valign="top" width="50%" style="padding-right:14px;border-top:1px solid ${F.line};">${pairRows(list.slice(0, half))}</td>
                  <td class="stack stack-flat" valign="top" width="50%" style="padding-left:14px;border-top:1px solid ${F.line};">${pairRows(list.slice(half))}</td>
                </tr>
              </table>`;
}

export interface FrontTableRow {
  /** Primera celda: HTML (rótulo, o cuadro de color + rótulo). */
  labelHtml: string;
  /** Resto de celdas, alineadas a la derecha: HTML. */
  cells: string[];
  strong?: boolean;
}

/** Tabla de comparación (semana contra semana, voces): cabecera y filas con filete. */
export function frontTable(head: string[], rows: FrontTableRow[], opts: { firstWidth?: string } = {}): string {
  if (!rows.length) return '';
  const first = opts.firstWidth ?? '34%';
  const th = head.map((h, i) => `<td align="${i === 0 ? 'left' : 'right'}"${i === 0 ? ` width="${first}"` : ''} style="padding:0 0 7px 0;border-bottom:1px solid ${F.ink};font-family:${FONT_LABEL};font-size:11.5px;line-height:1.3;color:${F.muted};">${esc(h)}</td>`).join('');
  const body = rows.map((r) => {
    const w = r.strong ? 700 : 400;
    const tds = r.cells.map((c) => `<td align="right" valign="top" style="padding:9px 0 9px 8px;border-bottom:1px solid ${F.line};font-family:${FONT_LABEL};font-size:13.5px;line-height:1.35;color:${F.text};">${c}</td>`).join('');
    return `<tr><td align="left" valign="top" style="padding:9px 0;border-bottom:1px solid ${F.line};font-family:${FONT_LABEL};font-size:13.5px;font-weight:${w};line-height:1.35;color:${F.ink};">${r.labelHtml}</td>${tds}</tr>`;
  }).join('\n                ');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>${th}</tr>
                ${body}
              </table>`;
}

/** Cita de una mención: el texto en serif y, debajo, quién y dónde + enlace. */
export function frontQuote(q: { textHtml: string; sourceHtml: string; url?: string | null; linkLabel?: string }): string {
  const link = q.url
    ? `<td align="right" valign="baseline" style="font-family:${FONT_LABEL};font-size:12.5px;font-weight:700;line-height:1.4;white-space:nowrap;"><a href="${esc(q.url)}" target="_blank" style="color:${F.ink};text-decoration:underline;">${esc(q.linkLabel ?? 'Ver la mención original')}</a></td>`
    : '';
  return `<div class="force-text-dark" style="font-family:${FONT_SERIF};font-size:19px;line-height:1.52;color:${F.text};">${q.textHtml}</div>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:10px;">
                <tr>
                  <td align="left" valign="baseline" style="font-family:${FONT_LABEL};font-size:12.5px;line-height:1.4;color:${F.muted};">${q.sourceHtml}</td>${link}
                </tr>
              </table>`;
}

/** Botón de acción (tinta, rectangular) y el dominio a la derecha. */
export function frontCta(url: string, text: string, domain = 'citizenecho.com'): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="left" valign="middle">
                    <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td bgcolor="${F.ink}" style="background:${F.ink};background-color:${F.ink};">
                          <a href="${esc(url)}" target="_blank" style="display:inline-block;padding:14px 20px;font-family:${FONT_LABEL};font-size:12.5px;font-weight:700;letter-spacing:0.1em;line-height:1.2;color:#FFFFFF;text-decoration:none;">${esc(upper(text))}</a>
                        </td>
                      </tr>
                    </table>
                  </td>
                  <td align="right" valign="middle" style="font-family:${FONT_LABEL};font-size:12.5px;color:${F.muted};">${esc(domain)}</td>
                </tr>
              </table>`;
}

// ------------------------------------------------------------
// Documento
// ------------------------------------------------------------

export interface FrontDocumentOpts {
  /** <title> del documento. */
  title: string;
  /** Vista previa del inbox (lo que se lee bajo el asunto). */
  preheader: string;
  kind: EmailKind;
  /** Etiqueta de edición (izquierda de la franja). Por defecto, la del tipo. */
  editionLabel?: string;
  /** Estado del correo: tiñe la etiqueta de edición y el filete grueso. */
  state?: FrontState | null;
  /** Centro de la franja: la agencia. */
  agency: string;
  /** Derecha de la franja: fecha de la edición o periodo. */
  dateLabel: string;
  /** Filas <tr> del contenido, ya renderizadas (ver `frontRow`). */
  contentRows: string;
  /** Texto extra del pie, tras la nota del tipo (metodología). Texto plano. */
  footerExtra?: string | null;
}

/**
 * Esqueleto: página gris, papel blanco de 640 px, cabecera centrada, franja de
 * edición, contenido y un pie dentro del papel cerrado por un filete.
 */
export function frontDocument(opts: FrontDocumentOpts): string {
  const meta = EMAIL_KIND_META[opts.kind];
  const edition = opts.editionLabel ?? EDITION_LABEL[opts.kind];
  const rule = stateRule(opts.state);
  const edColor = stateText(opts.state);
  const metaCell = `padding:8px 0;border-top:1px solid ${F.ink};border-bottom:3px solid ${rule};font-family:${FONT_LABEL};font-size:11px;line-height:1.3;`;
  const extra = (opts.footerExtra ?? '').trim();
  const footerExtra = extra ? ` ${esc(extra)}` : '';
  // Con nota de metodología, la nota del tipo se queda en su primera oración: el resto lo dice la metodología.
  const footerNote = extra ? `${meta.footerNote.split('. ')[0].replace(/\.$/, '')}.` : meta.footerNote;

  return `<!doctype html>
<html lang="es" style="color-scheme:light only;supported-color-schemes:light only;">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="x-apple-disable-message-reformatting">
  <meta name="color-scheme" content="light only">
  <meta name="supported-color-schemes" content="light only">
  <title>${esc(opts.title)}</title>
  <style>
    :root { color-scheme: light only; supported-color-schemes: light only; }
    body { margin: 0; padding: 0; background: ${F.page}; }
    a { color: ${F.ink}; }
    img { -ms-interpolation-mode: bicubic; }
    .appleLinks a { color: inherit !important; text-decoration: none !important; }
    /* Outlook.com / Office 365 en modo oscuro: fuerza el claro */
    [data-ogsc] .force-bg-page { background-color: ${F.page} !important; }
    [data-ogsc] .force-bg-white { background-color: ${F.paper} !important; }
    [data-ogsc] .force-text-dark { color: ${F.ink} !important; }
    u + .body .gmail-dark-fix { background: ${F.page} !important; }
    @media (prefers-color-scheme: dark) {
      .container, .container td, .container div, .container p, .container h1, .container h2, .container span, .container strong {
        color-scheme: light only !important;
      }
    }
    @media (max-width: 660px) {
      .container { width: 100% !important; }
      .px { padding-left: 20px !important; padding-right: 20px !important; }
      .np { font-size: 31px !important; }
      .h1 { font-size: 30px !important; line-height: 1.12 !important; }
      .deck { font-size: 17.5px !important; }
      .meta-c { font-size: 9.5px !important; letter-spacing: 0.05em !important; }
      .stack { display: block !important; width: 100% !important; box-sizing: border-box !important; padding-left: 0 !important; padding-right: 0 !important; border-left: 0 !important; border-right: 0 !important; }
      .stack-gap { padding-top: 16px !important; margin-top: 16px !important; border-top: 1px solid ${F.line} !important; }
      .stack-flat { border-top: 0 !important; }
      .stack-l { text-align: left !important; border-top: 0 !important; padding-top: 3px !important; }
      .fig-c { padding-left: 7px !important; padding-right: 7px !important; }
      .fig-first { padding-left: 0 !important; }
      .fig-last { padding-right: 0 !important; }
      .fig-v { font-size: 22px !important; }
      .hide-m { display: none !important; }
    }
  </style>
</head>
<body class="body" style="margin:0;padding:0;background:${F.page};font-family:${FONT_SERIF};color:${F.ink};-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${F.page};opacity:0;">
    ${esc(opts.preheader)}
  </div>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="force-bg-page" style="background:${F.page};">
    <tr>
      <td align="center" style="padding:24px 0;">
        <table role="presentation" class="container force-bg-white gmail-dark-fix" width="${FRONT_WIDTH}" cellpadding="0" cellspacing="0" border="0" bgcolor="${F.paper}" style="width:${FRONT_WIDTH}px;max-width:${FRONT_WIDTH}px;font-family:${FONT_SERIF};color:${F.ink};background:${F.paper};background-color:${F.paper};">

          <!-- CABECERA -->
          <tr>
            <td class="px" align="center" style="padding:30px ${PAD}px 0 ${PAD}px;">
              <div class="np force-text-dark" style="font-family:${FONT_SERIF};font-size:38px;font-weight:700;letter-spacing:-0.012em;line-height:1;color:${F.ink};">${esc(RADAR_BRAND.name)}</div>
              <div style="font-family:${FONT_SERIF};font-size:14px;font-style:italic;line-height:1.2;color:${F.text2};margin-top:6px;">${esc(RADAR_BRAND.byline)}</div>
            </td>
          </tr>
          <tr>
            <td class="px" style="padding:14px ${PAD}px 0 ${PAD}px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td class="meta-c" align="left" valign="middle" style="${metaCell}font-weight:700;letter-spacing:0.14em;color:${edColor};white-space:nowrap;">${esc(upper(edition))}</td>
                  <td class="meta-c" align="center" valign="middle" style="${metaCell}padding-left:10px;padding-right:10px;font-weight:700;letter-spacing:0.1em;color:${F.ink};">${esc(upper(opts.agency))}</td>
                  <td class="meta-c" align="right" valign="middle" style="${metaCell}letter-spacing:0.1em;color:${F.text2};white-space:nowrap;">${esc(upper(opts.dateLabel))}</td>
                </tr>
              </table>
            </td>
          </tr>

          ${opts.contentRows}

          <!-- PIE -->
          <tr>
            <td class="px" style="padding:26px ${PAD}px 28px ${PAD}px;">
              <div style="border-top:1px solid ${F.ink};padding-top:12px;font-family:${FONT_LABEL};font-size:11.5px;line-height:1.5;color:${F.muted};"><strong style="color:${F.text2};">${esc(RADAR_BRAND.full)} · ${esc(meta.subjectTag)}.</strong> ${esc(footerNote)}${footerExtra}</div>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
