/**
 * Última red de los correos «Primera plana»: quita del texto final las
 * oraciones que afirman una AUSENCIA («no consta…», «sin continuidad…», «no
 * registró…»). Las muestras son una selección: que algo no aparezca en ellas
 * no prueba que no ocurrió, y esas frases llegaban al correo por los bloques
 * nuevos (bajada, asuntos), que piden «lo que sigue abierto».
 *
 * Es determinista y solo quita: una bajada o un asunto que se queda sin texto
 * queda vacío y el correo omite el bloque.
 */
import { splitSentences } from './safety-net';
import type { Draft } from './types';

export const ABSENCE_RE = /(?<![\p{L}])(no\s+consta(?:n|ba|ron)?|sin\s+que\s+conste|no\s+(?:se\s+)?registr[oó]|sin\s+continuidad|sin\s+(?:nuev[oa]s?|m[aá]s)\s+(?:referencias?|menciones|publicaciones|reacciones|noticias|declaraciones)|no\s+hubo|(?:cerr[oó]|termin[oó]|transcurri[oó]|pas[oó])\s+sin(?![\p{L}])|sin\s+(?:noticias|novedades|actividad|publicaciones|cobertura|reacciones|críticas)(?:\s+(?:propias|nuevas))?|no\s+se\s+(?:inform[oó]|precis[oó]|aclar[oó]|ha\s+informado|ha\s+precisado)|no\s+hay\s+(?:información|datos|constancia))(?![\p{L}])/iu;

const plain = (s: string) => s.replace(/<[^>]+>/g, '');
const hasAbsence = (s: string) => ABSENCE_RE.test(plain(s));

function scrubText(text: string): string {
  if (!text || !hasAbsence(text)) return text;
  return splitSentences(text).filter((s) => !hasAbsence(s)).join(' ').trim();
}

/** Viñeta «<strong>Titular</strong> cuerpo»: si el titular afirma la ausencia, cae entera; si es el cuerpo, se podan sus oraciones. */
function scrubItem(item: string): string {
  if (!item || !hasAbsence(item)) return item;
  const m = item.match(/^(\s*<strong>[\s\S]*?<\/strong>)\s*([\s\S]*)$/i);
  if (!m) return scrubText(item);
  if (hasAbsence(m[1])) return '';
  const body = scrubText(m[2]);
  return body ? `${m[1]} ${body}` : '';
}

export function scrubAbsences(d: Draft): { draft: Draft; removed: string[] } {
  const removed: string[] = [];
  const track = (where: string, before: string, after: string) => { if (before !== after) removed.push(where); return after; };
  const out: Draft = { ...d };
  out.paragraph = track('párrafo', d.paragraph, scrubText(d.paragraph));
  if (d.deck !== undefined) out.deck = track('bajada', d.deck, scrubText(d.deck));
  if (d.context !== undefined) out.context = track('contexto', d.context, scrubText(d.context));
  out.highlights = d.highlights.map((h, i) => track(`viñeta ${i + 1}`, h, scrubItem(h))).filter((h) => plain(h).trim());
  if (d.comparison) out.comparison = d.comparison.map((h, i) => track(`comparación ${i + 1}`, h, scrubItem(h))).filter((h) => plain(h).trim());
  if (d.insights) {
    const f = (xs: string[], k: string) => xs.map((x, i) => track(`insight ${k} ${i + 1}`, x, scrubText(x))).filter((x) => plain(x).trim());
    out.insights = { negative: f(d.insights.negative, 'negativo'), neutral: f(d.insights.neutral, 'neutral'), positive: f(d.insights.positive, 'positivo') };
  }
  // Posicional: un asunto que afirma una ausencia queda en '' (el correo usa el nombre del asunto).
  if (d.issues) out.issues = d.issues.map((x, i) => track(`asunto ${i + 1}`, x, hasAbsence(x) ? '' : x));
  if (d.peaks) out.peaks = d.peaks.map((x, i) => track(`día pico ${i + 1}`, x, hasAbsence(x) ? '' : x)).filter((x) => x.trim());
  // Sin párrafo, sube el contexto: el correo no puede abrir sin texto.
  if (!plain(out.paragraph).trim() && out.context && plain(out.context).trim()) { out.paragraph = out.context; out.context = ''; }
  return { draft: out, removed };
}
