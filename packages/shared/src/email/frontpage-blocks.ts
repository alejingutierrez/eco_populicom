/**
 * Bloques de «Primera plana» que comparten el Diario y el Semanal: asuntos
 * abiertos, nivel de negatividad, «lo que se dijo» y los días pico. Los datos
 * los calcula el código (INT-01: `buildOpenIssues`, `buildSustainedLevel`);
 * el motor solo aporta el nombre legible de cada asunto y su punto abierto.
 *
 * Regla que viene de INT-01 y se conserva: la etapa de un asunto («baja»)
 * nunca va sola; lleva sus dos cifras y su % de negativas en la misma línea,
 * para que una baja de volumen no se lea como mejora. Esas cifras van en la
 * línea de dato del asunto, no en la prosa.
 */
import { formatShortDay } from '../format-period';
import type { OpenIssue, OpenIssuesResult } from '../narratives/open-issues';
import type { SustainedLevel, SustainedWindow } from '../narratives/sustained-level';
import { esc, fmtInt } from './chrome';
import { splitIssueTitle, splitPeak } from './editorial';
import {
  FRONT as F,
  frontIssues,
  frontNote,
  frontProse,
  frontSectionHead,
  frontStrong,
  frontToneItems,
  type FrontIssue,
  type FrontToneItem,
} from './frontpage';
import { issueStageText, issueVoiceText } from './interpretation-blocks';

const daysOpenText = (n: number) => (n === 1 ? '1 día abierto' : `${fmtInt(n)} días abierto`);
const capitalize = (s: string | null) => (s ? s.charAt(0).toLocaleUpperCase('es') + s.slice(1) : s);

/** Un asunto del cálculo + el texto del motor → ítem de la lista. */
function issueItem(i: OpenIssue, title: string | null | undefined): FrontIssue {
  const named = splitIssueTitle(title);
  const since = `desde el ${formatShortDay(i.openSince)}${i.reopened ? ' · reabierto' : ''}`;
  return {
    title: named?.topic ?? i.name,
    question: named ? capitalize(named.question) : (i.lead ? `Lo más activo: ${i.lead.name}` : null),
    lines: [
      `${daysOpenText(i.daysOpen)} · ${since}`,
      `${issueStageText(i)} · ${i.negPct}% negativas`,
      `Voz principal: ${issueVoiceText(i)}`,
    ],
  };
}

/**
 * Sección «Asuntos abiertos»: hasta 3 asuntos con su tema, su punto abierto y
 * sus líneas de dato, y al pie la cobertura. Sin asuntos, lo dice (no se
 * omite). `null` → cadena vacía (correo legacy o carga fallida).
 * `titles[i]` nombra al asunto i («Tema: punto abierto»); si falta, se usa el
 * nombre del asunto.
 */
export function frontOpenIssuesBlock(
  issues: OpenIssuesResult | null | undefined,
  titles?: Array<string | null> | null,
  opts: { rule?: 'thin' | 'none' } = {},
): string {
  if (!issues) return '';
  const list = issues.issues.slice(0, 3);
  // Sin filete cuando arriba está el recuadro de atención, que ya cierra con uno.
  const head = frontSectionHead('Issue tree · Asuntos abiertos', { rule: opts.rule ?? 'thin' });
  const body = list.length
    ? frontIssues(list.map((i, k) => issueItem(i, titles?.[k])))
    : frontNote(esc(`Sin asuntos abiertos esta semana: ninguna historia tuvo ${issues.thresholds.minWeek} menciones o más en 7 días con actividad en los últimos ${issues.thresholds.recentDays}.`), { top: 10 });
  const c = issues.coverage;
  const more = issues.openCount > list.length ? ` · ${fmtInt(issues.openCount)} asuntos abiertos en total` : '';
  const foot = c.pct !== null
    ? frontNote(esc(`${c.pct} de cada 100 menciones de los 7 días pertenecen a un asunto identificado${more}`), { top: list.length ? 0 : 8 })
    : '';
  return `${head}
              ${body}
              ${foot}`;
}

function levelWindow(w: SustainedWindow): string {
  if (!w.enoughBase || w.negPct === null) return `base insuficiente en ${w.days} días`;
  const v = w.overNegPct
    ? `<strong style="color:${F.negText};">${w.negPct}%</strong>`
    : frontStrong(`${w.negPct}%`);
  return `${v} en ${w.days} días`;
}

/**
 * Nivel de negatividad a 14 y 28 días contra el umbral, en una línea. Va junto
 * a las variaciones para que una baja no se lea sola. Vacío sin nivel.
 */
export function frontLevelHtml(level: SustainedLevel | null | undefined): string {
  if (!level) return '';
  return `Nivel de negatividad: ${levelWindow(level.d14)}, ${levelWindow(level.d28)} · umbral ${level.thresholds.negPct}%`;
}

/** Insights por sentimiento → ítems rotulados por tono, en orden crítico · informativo · favorable. */
export function frontSaidBlock(
  insights: { negative: string[]; neutral: string[]; positive: string[] } | null | undefined,
  opts: { title: string; aside?: string | null; empty?: string },
): string {
  const items: FrontToneItem[] = [];
  for (const tone of ['negative', 'neutral', 'positive'] as const) {
    for (const html of insights?.[tone] ?? []) {
      if (html && html.trim()) items.push({ tone, html });
    }
  }
  const head = frontSectionHead(opts.title, { aside: opts.aside ?? undefined });
  const body = items.length
    ? frontToneItems(items)
    : frontNote(esc(opts.empty ?? 'Sin señal suficiente en este periodo.'), { top: 10 });
  return `${head}
              ${body}`;
}

/** Días pico: «<strong>Martes 1:</strong> qué pasó.» en un párrafo chico. Vacío sin ítems. */
export function frontPeaksHtml(peaks: string[] | null | undefined, opts: { top?: number } = {}): string {
  const parts = (peaks ?? [])
    .map((p) => splitPeak(p))
    .filter((p): p is { day: string | null; text: string } => Boolean(p))
    .slice(0, 3)
    .map((p) => {
      const text = /[.!?»]$/.test(p.text.trim()) ? p.text.trim() : `${p.text.trim()}.`;
      return p.day ? `<strong>${esc(p.day)}:</strong> ${text}` : text;
    });
  if (!parts.length) return '';
  return frontProse(parts.join(' '), { top: opts.top ?? 12, size: 14.5 });
}
