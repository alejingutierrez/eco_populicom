/**
 * Corte de un texto del modelo en FIN DE ORACIÓN.
 *
 * Los textos se cortaban con `.slice(0, 1400)` sobre el HTML. Medido el
 * 8-dic-2026: 259 de 363 resúmenes de periodo medían exactamente 1,400
 * caracteres y 257 no terminaban en punto (166 de 254 en ventanas de hasta 7
 * días, 59 de 65 de 8 a 31 y 34 de 44 de más de 31); el corte podía además
 * caer dentro de una etiqueta `<strong>`.
 *
 * Aquí el tope se mide sobre el texto VISIBLE (sin etiquetas), se corta en el
 * último fin de oración que cabe y se cierran las etiquetas que queden
 * abiertas. Función pura, sin dependencias.
 */

/** Tope de caracteres visibles de los textos del periodo y del insight de métrica. */
export const TEXT_MAX_VISIBLE = 1400;

/** Si el último fin de oración queda antes de esta fracción del tope, se corta por palabra. */
const MIN_SENTENCE_SHARE = 0.5;

const SENTENCE_END = new Set(['.', '!', '?', '…']);
const CLOSERS = new Set(['"', '»', '”', ')', '’']);

export function clipAtSentence(html: string, max: number = TEXT_MAX_VISIBLE): string {
  const text = String(html ?? '').trim();
  // Recorrido único: cuenta lo visible, recuerda el último fin de oración y la
  // última frontera de palabra que caben, y qué etiquetas están abiertas ahí.
  let visible = 0;
  let i = 0;
  const open: string[] = [];
  let sentenceCut = -1;
  let sentenceOpen: string[] = [];
  let wordCut = -1;
  let wordOpen: string[] = [];
  let overflow = false;
  const closeAll = (names: string[]) => [...names].reverse().map((n) => `</${n}>`).join('');

  while (i < text.length) {
    const ch = text[i];
    if (ch === '<') {
      const close = text.indexOf('>', i);
      // Etiqueta sin cerrar al final (el modelo se quedó a medias): se descarta.
      if (close === -1) return text.slice(0, i).trimEnd() + closeAll(open);
      const m = /^<\s*(\/)?\s*([a-zA-Z][a-zA-Z0-9]*)/.exec(text.slice(i, close + 1));
      if (m) {
        const name = m[2].toLowerCase();
        if (m[1]) {
          const at = open.lastIndexOf(name);
          if (at !== -1) open.splice(at, 1);
          // Un cierre pegado a un fin de oración («…fin.</strong>») entra en el corte.
          if (sentenceCut === i) { sentenceCut = close + 1; sentenceOpen = [...open]; }
        } else if (!/\/\s*>$/.test(text.slice(i, close + 1)) && name !== 'br') {
          open.push(name);
        }
      }
      i = close + 1;
      continue;
    }
    if (visible >= max) { overflow = true; break; }
    visible += 1;
    i += 1;
    if (/\s/.test(ch)) {
      wordCut = i - 1;
      wordOpen = [...open];
      continue;
    }
    if (SENTENCE_END.has(ch)) {
      // «0.58» y «44.1 %» no terminan una oración: tras el punto viene un dígito.
      let j = i;
      while (j < text.length && CLOSERS.has(text[j])) j += 1;
      const next = text[j];
      const isEnd = next === undefined || /\s/.test(next) || next === '<';
      if (isEnd && visible + (j - i) <= max) {
        visible += j - i;
        i = j;
        sentenceCut = i;
        sentenceOpen = [...open];
      }
    }
  }

  if (!overflow) return text;

  if (sentenceCut !== -1 && visibleLength(text.slice(0, sentenceCut)) >= max * MIN_SENTENCE_SHARE) {
    return text.slice(0, sentenceCut).trimEnd() + closeAll(sentenceOpen);
  }
  // Sin un fin de oración razonable (una sola oración larguísima): por palabra y con puntos suspensivos.
  const cut = wordCut !== -1 ? wordCut : i;
  return text.slice(0, cut).replace(/[\s,;:—–-]+$/, '') + '…' + closeAll(wordCut !== -1 ? wordOpen : open);
}

/** Largo del texto sin etiquetas. */
export function visibleLength(html: string): number {
  return String(html ?? '').replace(/<[^>]*>/g, '').length;
}
