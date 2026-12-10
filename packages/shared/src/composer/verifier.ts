/**
 * Verificador final (INT-02, cierre; tercera vuelta).
 *
 * El QA por modelo revisa el PRIMER borrador; lo que escribe el corrector sale
 * sin que nadie lo coteje contra las menciones. La muestra del 1 y 2-dic-2026
 * (motor 1.3.0) dio 18,5 % de bloques con defecto y ninguno era de los que ve
 * el código: citas atribuidas al medio equivocado, un comentario repartido
 * entre dos personas, la fecha de la nota tomada por la del hecho, «se limitó
 * a» con más cosas en las menciones del día.
 *
 * Este rol lee el texto YA RELLENADO que se va a enviar, bloque por bloque,
 * contra los hechos y las muestras, y devuelve la oración exacta que no se
 * sostiene. No reescribe: el código quita esa oración
 * (`applyVerifierFindings`). Quitar es seguro; reescribir abriría otra vuelta
 * de errores sin revisar.
 */
import { isEditorialDraft, listDraftUnits, mapDraft, stripTags } from './lint';
import { factsBlock, type FactPackage } from './facts';
import { HEADLINE_HARD_MAX_CHARS, HEADLINE_HARD_MAX_WORDS, pruneSentences, splitLead, type SafetyNetLogEntry } from './safety-net';
import { samplesBlock } from './samples';
import type { AnnotatedSampleSet, Draft, Fact } from './types';

export const VERIFIER_TYPES = [
  'atribucion', 'persona', 'fecha', 'ausencia_o_exclusividad', 'cifra_de_otro_sujeto', 'cifra', 'cuantificador', 'contradiccion', 'otro',
] as const;
export type VerifierType = (typeof VERIFIER_TYPES)[number];

export interface VerifierFinding {
  /** Código del bloque (`B3`). */
  block: string;
  /** La oración defectuosa, copiada tal cual del bloque. */
  quote: string;
  type: VerifierType;
  why: string;
  /** Cita corta del hecho o de la muestra que lo contradice. */
  evidence: string;
  /** Solo en un hallazgo sobre el titular: el mismo titular con el cambio mínimo que lo hace cierto. */
  fix?: string;
}

export const VERIFIER_SCHEMA = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          block: { type: 'string' },
          quote: { type: 'string' },
          type: { type: 'string', enum: VERIFIER_TYPES as unknown as string[] },
          why: { type: 'string' },
          evidence: { type: 'string' },
          fix: { type: 'string', description: 'Solo si el bloque es el titular: el mismo titular con el cambio mínimo que lo hace cierto. En cualquier otro bloque, omítelo.' },
        },
        required: ['block', 'quote', 'type', 'why', 'evidence'],
      },
    },
  },
  required: ['findings'],
};

export const VERIFIER_SYSTEM =
  'Eres el verificador final de un correo de monitoreo de conversación pública sobre una agencia del gobierno de Puerto Rico. No sabes quién lo escribió. Cotejas cada afirmación contra los hechos y las menciones que se te dan, y señalas solo lo que esa evidencia contradice. No reescribes ni opinas del estilo.';

export const VERIFIER_TASK = `

TAREA: revisa cada bloque, oración por oración, contra los HECHOS y las MENCIONES. Para cada afirmación busca la mención o el hecho que la sostiene y compárala palabra por palabra. Señala una oración SOLO si la evidencia la contradice o dice menos de lo que la oración afirma:

1. atribucion — quién dijo, publicó o tituló algo. Mira el autor de la mención. Un medio que informa que alguien celebró no es un medio que celebra. Una frase entre comillas es de quien la trae en su mención, no de otro medio que cubrió lo mismo. Lo que narra el medio no es lo que dijo la persona citada.
2. persona — un solo comentario no son dos personas («uno dijo… y otro…»); una misma persona nombrada de dos formas no son dos; no se le añade a nadie un cargo, un oficio o un vínculo que su mención no dice.
3. fecha — «escrito el» es el día en que se publicó la mención. El hecho puede ser de otro día («anoche», «ayer», «el lunes»): la oración no puede fechar el hecho con el día de la nota, ni decir que un medio publicó un día cuando su mención es de otro.
4. ausencia_o_exclusividad — «se limitó a», «solo», «la única», «el único», «nadie», «sin menciones», «sin reacciones», «todo el día», «el resto del día». Cuenta en las menciones de ese día y en la serie de HECHOS: si hay una más, la oración es falsa.
5. cifra_de_otro_sujeto — cada cifra de HECHOS dice en su etiqueta de qué es. Las cifras de un asunto («días abierto», «menciones del asunto», «% de las interacciones») son solo de ese asunto: no se pegan a otro hecho que la oración venía contando. El nivel a 14 y 28 días es de toda la agencia, no de un tema.
6. cifra — un número, conteo o monto que no coincide con HECHOS ni con las menciones.
7. cuantificador — «la mayor parte», «la mayoría», «casi todos», «varios» (pide 3 o más), «muchos», «buena parte», cuando las cifras o las menciones muestran menos.
8. contradiccion — dos bloques que no pueden ser ciertos a la vez; señala el que la evidencia desmiente.

BLOQUES DEL CORREO: (bajada) y (contexto) se revisan como el párrafo. En una viñeta, la primera oración es su titular: tiene que decir lo mismo que el texto que le sigue y que las menciones. (atención) sugiere qué dato conviene tener a mano: no revises la sugerencia, revisa el señalamiento, la pregunta, el plazo o la decisión que nombra, y señálala si no consta en las menciones o si las menciones lo contradicen. (asunto N) tiene la forma «Tema: punto que sigue abierto»: señálalo si las menciones muestran que ese punto ya se resolvió, o si lo que dice del tema no coincide con ellas. (día pico N) tiene la forma «Día N: qué pasó»: señálalo si las menciones escritas ese día cuentan otra cosa o el hecho es de otro día (tipo 'fecha').

EL TITULAR (titular) se revisa igual que el resto: quién hizo o dijo qué, cuándo y a quién. Si la evidencia lo contradice, en 'quote' copia el titular completo y en 'fix' escribe el MISMO titular con el cambio mínimo que lo hace cierto: quita o cambia solo la parte que la evidencia contradice (por ejemplo, deja solo a la persona que sí lo dijo). No le añadas cifras, nombres ni datos que el titular no traía, no lo alargues y no le pongas punto final. 'fix' va solo en un hallazgo sobre el titular.

NO es defecto: el estilo; un redondeo razonable; la cláusula de nivel «a 14 días el X % de las menciones es negativo y a 28 días el Y %» al lado de una variación o de un asunto (la exige una regla del correo y habla de toda la agencia: no la señales aunque la oración venga hablando de un tema); citar un medio o un dato que no aparece en las menciones (son una selección, no todas), salvo que contradiga algo que sí aparece. La falta de evidencia no es defecto; la contradicción con la evidencia sí.

En 'quote' copia la oración defectuosa COMPLETA y TAL CUAL está en el bloque, de la primera palabra al punto final, sin cambiarle nada. Una entrada por oración. En 'evidence' copia el fragmento del hecho o de la mención que la contradice. Escribe 'why' en español, en una o dos oraciones. Si un bloque está bien, no lo menciones. Si todo está bien, devuelve la lista vacía.`;

export interface VerifierBlock { code: string; where: string; text: string }

/**
 * Texto de un bloque tal como lo lee el verificador: sin HTML. Una viñeta con
 * titular inicial (`<strong>…</strong>`) se entrega con el titular cerrado como
 * una oración aparte, para que lo pueda citar solo.
 */
function blockText(text: string, kind: string): string {
  const flat = (s: string) => stripTags(s).replace(/\s+/g, ' ').trim();
  const lead = kind === 'item' ? splitLead(text) : null;
  if (!lead) return flat(text);
  const title = flat(lead.lead);
  return `${/[.!?…]$/.test(title) ? title : `${title}.`} ${flat(lead.rest)}`.trim();
}

/** Bloques no vacíos del borrador, en el orden en que se leen: `B1`, `B2`… */
export function verifierBlocks(d: Draft): VerifierBlock[] {
  return listDraftUnits(d)
    .filter((u) => stripTags(u.text ?? '').trim())
    .map((u, i) => ({ code: `B${i + 1}`, where: u.where, text: blockText(u.text, u.kind) }));
}

export interface VerifierPromptInput {
  agencyName: string;
  scope: 'day' | 'period';
  pkg: Pick<FactPackage, 'dayLabel' | 'startLabel' | 'endLabel' | 'windowDays'>;
  facts: Record<string, Fact>;
  samples: AnnotatedSampleSet | null;
  /** Texto ya rellenado, tal como se va a enviar. */
  final: Draft;
}

export function verifierUser(i: VerifierPromptInput): string {
  const head = i.scope === 'day'
    ? `AGENCIA: ${i.agencyName}\nDÍA QUE SE RESUME: ${i.pkg.dayLabel}. PERIODO DE CONTEXTO: del ${i.pkg.startLabel} al ${i.pkg.endLabel}.`
    : `AGENCIA: ${i.agencyName}\nPERIODO QUE SE RESUME: del ${i.pkg.startLabel} al ${i.pkg.endLabel}.`;
  const samples = i.samples ? samplesBlock(i.samples, { includeToday: i.scope === 'day', windowDays: i.pkg.windowDays }) : '(sin muestras)';
  const blocks = verifierBlocks(i.final).map((b) => `[${b.code}] (${b.where}) ${b.text}`).join('\n');
  return `${head}\n\nHECHOS (cifras calculadas; la etiqueta dice de qué es cada una):\n${factsBlock(i.facts, false)}\n\n${samples}\n\nTEXTO A VERIFICAR, POR BLOQUES:\n${blocks}${VERIFIER_TASK}`;
}

export function normalizeVerifierFindings(raw: unknown): VerifierFinding[] {
  const list = (raw as { findings?: unknown })?.findings;
  if (!Array.isArray(list)) throw new Error('verificador: la respuesta no trae findings[]');
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  return list
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    .map((x) => ({
      block: s(x.block).toUpperCase().match(/B\d+/)?.[0] ?? '',
      quote: s(x.quote),
      type: ((VERIFIER_TYPES as readonly string[]).includes(s(x.type)) ? s(x.type) : 'otro') as VerifierType,
      why: s(x.why),
      evidence: s(x.evidence),
      ...(s(x.fix) ? { fix: s(x.fix) } : {}),
    }))
    .filter((f) => f.block && f.quote);
}

const norm = (s: string) => stripTags(s ?? '').normalize('NFC').toLowerCase().replace(/[«»"“”'‘’]/g, '').replace(/[^\p{L}\p{N}%$]+/gu, ' ').trim();

/**
 * ¿Esta oración es la que citó el verificador? Sirve la coincidencia exacta,
 * que una contenga a la otra, o que compartan casi todas las palabras (el
 * modelo a veces recorta el final o cambia una comilla).
 */
export function sentenceMatchesQuote(sentence: string, quote: string): boolean {
  const a = norm(sentence);
  const b = norm(quote);
  if (!a || !b) return false;
  if (a === b) return true;
  if (b.length >= 25 && a.includes(b)) return true;
  if (a.length >= 25 && b.includes(a)) return true;
  const wa = new Set(a.split(' '));
  const wb = b.split(' ');
  if (wb.length < 6) return false;
  const shared = wb.filter((w) => wa.has(w)).length;
  return shared / wb.length >= 0.85 && shared / wa.size >= 0.6;
}

/** «A 14 días el 27 % de las menciones es negativo y a 28 días el 28 %.» */
const LEVEL_ONLY_RE = /^A (14|28) días el [^.]{1,12}% de las menciones es negativo( y a 28 días el [^.]{1,12}%)?\.?$/u;

/**
 * ¿Sirve como titular la corrección que propuso el verificador? Tiene que ser
 * otro texto que el original, caber en los límites duros del titular y no
 * traer ninguna cifra que el original no tuviera. Devuelve el titular limpio
 * (sin HTML ni punto final) o null.
 */
export function usableHeadlineFix(fix: string | undefined, original: string): string | null {
  const t = stripTags(fix ?? '').replace(/\s+/g, ' ').trim().replace(/\.$/u, '');
  if (!t || norm(t) === norm(original)) return null;
  if (t.split(' ').length > HEADLINE_HARD_MAX_WORDS || t.length > HEADLINE_HARD_MAX_CHARS) return null;
  if (t.split(' ').length < 3) return null;
  const digits = (s: string) => stripTags(s).match(/\d+(?:[.,]\d+)*/g) ?? [];
  const had = new Set(digits(original));
  if (digits(t).some((n) => !had.has(n))) return null;
  return t;
}

export interface VerifierHeadlineOptions {
  /** ¿Pasa este titular las reglas de código del titular (las mismas de `enforceHeadline` y el lint)? */
  accepts: (headline: string) => boolean;
  /** Titular que va si la corrección no sirve: el determinista. */
  fallback: string;
}

export interface VerifierApplyResult {
  draft: Draft;
  log: SafetyNetLogEntry[];
  /** Hallazgos cuya cita no se encontró en su bloque (o sobre el titular): no cambian nada. */
  unapplied: VerifierFinding[];
}

/**
 * Quita del borrador las oraciones que el verificador señaló. Un hallazgo
 * sobre el titular lo reemplaza (`opts.headline`): por la corrección mínima
 * que propone el verificador si pasa las reglas de código, o por el
 * determinista. Sin `opts.headline` queda como aviso, como antes del 10-dic-2026
 * (ese día salió el primer titular mal atribuido en tres mediciones). Un ítem que queda vacío se
 * retira; un párrafo vacío lo repone quien llama.
 *
 * En un correo editorial (`opts.editorial`; por defecto, si el borrador trae
 * los bloques editoriales) se respeta el tipo de bloque: una viñeta conserva
 * su titular inicial y, si el hallazgo es sobre el titular o no le queda
 * cuerpo, sale entera; la atención y cada día pico son todo o nada; un asunto
 * señalado queda en '' en su sitio (la lista de asuntos no se acorta).
 */
export function applyVerifierFindings(final: Draft, findings: VerifierFinding[], opts: { editorial?: boolean; headline?: VerifierHeadlineOptions } = {}): VerifierApplyResult {
  const editorial = opts.editorial ?? isEditorialDraft(final);
  const blocks = verifierBlocks(final);
  const byWhere = new Map<string, VerifierFinding[]>();
  const unapplied: VerifierFinding[] = [];
  const onHeadline: VerifierFinding[] = [];
  for (const f of findings) {
    const b = blocks.find((x) => x.code === f.block);
    if (b?.where === 'titular' && opts.headline) { onHeadline.push(f); continue; }
    if (!b || b.where === 'titular') { unapplied.push(f); continue; }
    byWhere.set(b.where, [...(byWhere.get(b.where) ?? []), f]);
  }
  const log: SafetyNetLogEntry[] = [];
  const REMOVED = '\u0000verifier\u0000';
  const marked = mapDraft(final, (text, where, kind) => {
    const mine = byWhere.get(where);
    if (!mine?.length) return text;
    const used = new Set<VerifierFinding>();
    const r = pruneSentences(text, kind, (s) => {
      // La oración de nivel que añade el código (`levelSentence`) no se quita nunca.
      const hits = LEVEL_ONLY_RE.test(stripTags(s).trim()) ? [] : mine.filter((f) => sentenceMatchesQuote(s, f.quote));
      hits.forEach((h) => used.add(h));
      return hits.map((h) => ({ where, type: 'verificador' as const, quote: `${h.type}: ${h.why}`.slice(0, 400), severity: 'hard' as const }));
    }, { editorial, dropDependents: true });
    for (const x of r.removed) log.push({ action: 'frase_removida', where, text: x.text, reasons: x.reasons });
    unapplied.push(...mine.filter((f) => !used.has(f)));
    // Ítem de lista vacío: sale de la lista. La atención, un día pico o un asunto quedan en ''.
    return kind === 'item' && r.emptied ? REMOVED : r.text;
  });
  const keep = (xs: string[] | undefined) => (xs ?? []).filter((x) => x !== REMOVED);
  const draft: Draft = { ...marked, highlights: keep(marked.highlights) };
  if (marked.insights) draft.insights = { negative: keep(marked.insights.negative), neutral: keep(marked.insights.neutral), positive: keep(marked.insights.positive) };
  if (marked.comparison) draft.comparison = keep(marked.comparison);
  if (marked.sections) draft.sections = Object.fromEntries(Object.entries(marked.sections).map(([k, s]) => [k, { narrative: s.narrative, points: keep(s.points) }]));
  // Un día pico señalado sale de la lista; `issues` es posicional y no se filtra.
  if (marked.peaks) draft.peaks = marked.peaks.filter((x) => stripTags(x).trim());
  // Titular señalado: va la corrección mínima del verificador si pasa las reglas
  // de código del titular; si no, el determinista. Nunca sale el señalado.
  if (onHeadline.length && opts.headline) {
    const fix = onHeadline.map((f) => usableHeadlineFix(f.fix, final.headline)).find((x): x is string => !!x && opts.headline!.accepts(x));
    const after = fix ?? opts.headline.fallback;
    log.push({
      action: 'titular_reemplazado', where: 'titular', text: final.headline, after,
      reasons: onHeadline.map((h) => ({ where: 'titular', type: 'verificador' as const, quote: `${h.type}: ${h.why}`.slice(0, 400), severity: 'hard' as const })),
    });
    draft.headline = after;
  }
  return { draft, log, unapplied };
}
