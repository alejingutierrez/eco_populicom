/**
 * Orquestación del motor (spec 10.1): hechos (código) → analista → redactor →
 * QA código + QA agente → corrector (solo si hay defectos) → red de seguridad
 * → archivo. Port de `run` del prototipo (agents.py).
 *
 * Perfiles editoriales (`shape.editorial`: los correos `daily` y `weekly`,
 * «Primera plana», motor 2.0.0): el borrador trae además bajada, contexto,
 * atención, asuntos y días pico, y la prosa no lleva cifras. Las mismas etapas
 * corren con las reglas de `./editorial`; un perfil sin la bandera pasa por
 * exactamente el mismo código de antes.
 *
 * `compose` NUNCA lanza: ante cualquier fallo devuelve un texto (en el peor
 * caso, titular y párrafo deterministas) y el registro del error.
 */
import { composeSubject, toSendLogArchive, type ComposerArchiveSink, type Composition } from './archive';
import { buildPromptContext } from './context';
import { bodyClaimDefects, enforceBodyClaims } from './body-check';
import { scrubAbsences } from './absence-scrub';
import { editorialDefects, editorialIssues, enforceEditorial, fitIssueSlots, type EditorialCheckContext } from './editorial';
import { buildFactPackage, type FactPackage } from './facts';
import { enforceHeadline, hardHeadlineDefects, headlineDefects } from './headline-check';
import { directionLevelDefects, enforceLevelRules } from './interpretation';
import { buildLintContext, codeLint, fillDraft, hardDefects, headlineLengthDefects, lintDraft, stripTags, type LintContext } from './lint';
import { COMPOSER_PROFILES, getProfile, type ComposerProfile, type ComposerProfileId } from './profiles';
import { COMPOSER_PROMPT_VERSION, COMPOSER_VERSION } from './prompts';
import type { RoleCallRecord, RoleRuntime } from './roles/call';
import { runAnalyst } from './roles/analyst';
import { runCorrector } from './roles/corrector';
import { runQa } from './roles/qa';
import { runVerifier } from './roles/verifier';
import { runWriter } from './roles/writer';
import { deterministicHeadline, deterministicParagraph, pruneSentences, safetyNet, type SafetyNetLogEntry } from './safety-net';
import type { CodeDefect, ComposerInput, ComposerLlm, Draft, Findings, QaDefect, RoleModels } from './types';
import { applyVerifierFindings, type VerifierFinding } from './verifier';
import { VETOED_VERSION } from './vetoed';

export const COMPOSER_MODEL_OPUS = 'us.anthropic.claude-opus-4-6-v1';
export const COMPOSER_MODEL_SONNET = 'us.anthropic.claude-sonnet-4-6';
/**
 * Verificador final. Medido el 2-dic-2026 sobre 341 bloques ya revisados:
 * Opus 5.5 vio 39 de 46 defectos confirmados con 16 bloques marcados de más
 * (casi todos defectos reales que la revisión no había visto); Sonnet 5.5 vio
 * 28 y Sonnet 4.6, 27 con 87 de más.
 */
export const COMPOSER_MODEL_VERIFIER = 'us.anthropic.claude-opus-5-5';

/** Opus para analista, redactor y corrector; Sonnet para el QA (otra familia de jueces). */
export const DEFAULT_ROLE_MODELS: RoleModels = {
  analyst: COMPOSER_MODEL_OPUS,
  writer: COMPOSER_MODEL_OPUS,
  qa: COMPOSER_MODEL_SONNET,
  corrector: COMPOSER_MODEL_OPUS,
  verifier: COMPOSER_MODEL_VERIFIER,
};

export interface ComposeOptions {
  /** Cliente LLM inyectado. Sin él, el motor devuelve el texto determinista (degradado). */
  llm?: ComposerLlm | null;
  models?: Partial<RoleModels>;
  /** Intentos por rol (default 3). */
  retries?: number;
  backoffMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** No escribe el archivo aunque haya sink; devuelve la composición completa. */
  dryRun?: boolean;
  archive?: ComposerArchiveSink | null;
  /** Sustituye la base del system prompt del perfil (constitución + rol). */
  systemBase?: string;
  minBase?: number;
  now?: () => Date;
  log?: (msg: string) => void;
}

export interface ComposeResult {
  final: Draft;
  headline: string;
  subject: string | null;
  composition: Composition;
  /** true si no hubo errores en ninguna etapa. */
  ok: boolean;
  degraded: boolean;
  archived: boolean;
}

function emptyDraft(profile: ComposerProfile, headline: string, paragraph: string): Draft {
  const d: Draft = { headline, paragraph, highlights: [] };
  if (profile.shape.insights) d.insights = { negative: [], neutral: [], positive: [] };
  if (profile.shape.comparison) d.comparison = [];
  if (profile.shape.sections?.length) d.sections = Object.fromEntries(profile.shape.sections.map((k) => [k, { narrative: '', points: [] }]));
  if (profile.shape.editorial) { d.deck = ''; d.context = ''; d.attention = ''; d.issues = []; d.peaks = []; }
  return d;
}

/** Sin repetidos: el mismo defecto visto en el borrador con marcadores y en el rellenado cuenta una vez. */
function uniqueDefects(list: CodeDefect[]): CodeDefect[] {
  const seen = new Set<string>();
  return list.filter((d) => {
    const k = `${d.where}|${d.type}|${d.quote}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** `getProfile` sin lanzar: null si el id no existe o el objeto no tiene forma de perfil. */
function safeGetProfile(p: ComposerProfileId | ComposerProfile): ComposerProfile | null {
  try {
    const r = getProfile(p);
    return r && typeof r === 'object' && r.shape && r.stages ? r : null;
  } catch {
    return null;
  }
}

const secs = (t0: number) => Math.round((Date.now() - t0) / 100) / 10;

export async function compose(
  profileRef: ComposerProfileId | ComposerProfile,
  input: ComposerInput,
  optionsIn: ComposeOptions = {},
): Promise<ComposeResult> {
  // El contrato es «nunca lanza»: tolera `null` (p. ej. config leída de la DB).
  const options: ComposeOptions = optionsIn ?? {};
  const now = options.now ?? (() => new Date());
  const startedAt = now().toISOString();
  const tAll = Date.now();
  const errors: string[] = [];
  const calls: RoleCallRecord[] = [];
  const stageSeconds: Record<string, number> = {};
  const models: RoleModels = { ...DEFAULT_ROLE_MODELS, ...(options.models ?? {}) };
  // Un id de perfil desconocido (WP-6 puede leerlo de config) no puede tumbar
  // el envío: se usa `daily` y queda registrado como error.
  let profile = safeGetProfile(profileRef);
  if (!profile) {
    errors.push(`perfil desconocido: ${String((profileRef as ComposerProfile)?.id ?? profileRef)}; se usa daily`);
    profile = COMPOSER_PROFILES.daily;
  }
  const dryRun = !!options.dryRun;

  let pkg: FactPackage | null = null;
  let findings: Findings | null = null;
  let draft1Raw: Draft | null = null;
  let draft1: Draft | null = null;
  let draft2Raw: Draft | null = null;
  let draft2: Draft | null = null;
  let qaAgent: QaDefect[] = [];
  let qaAgentRan = false;
  let codeProbs: CodeDefect[] = [];
  let correctorRan = false;
  let final: Draft;
  let netLog: SafetyNetLogEntry[] = [];
  let residual: CodeDefect[] = [];
  let warnings: CodeDefect[] = [];
  /** Borrador con marcadores que se envió (redactor o corrector), para los avisos de nivel. */
  let sentRaw: Draft | null = null;
  /** Avisos del titular enviado (dominio, ancla). */
  let headlineWarnings: CodeDefect[] = [];
  let verifier: { ran: boolean; findings: VerifierFinding[]; unapplied: VerifierFinding[] } | undefined;
  let degraded = errors.length > 0;
  /** Correo «Primera plana»: bloques editoriales y prosa sin cifras. */
  const editorial = !!profile.shape.editorial;
  const det = { editorial };
  /** Contexto de las reglas editoriales (se arma al usarlo: necesita los hallazgos). */
  let edCtx: (() => EditorialCheckContext) | null = null;

  try {
    // 0. Hechos y contexto (código).
    let t = Date.now();
    pkg = buildFactPackage(input, { minBase: options.minBase });
    const lintCtx: LintContext = buildLintContext(pkg, input.samples, input.nameWhitelist ?? [], { editorial });
    const ctx = buildPromptContext(profile, input, pkg, input.samples);
    const levelCtx = { facts: pkg.facts, sustained: input.sustainedLevel?.sustained, editorial };
    const bodyCtx = { facts: pkg.facts, scope: profile.scope, editorial };
    const headlineCtx = { pkg, scope: profile.scope, agencyNames: [input.agency?.name, input.agency?.shortName], editorial };
    // Asuntos abiertos que ve el redactor, en el orden de la tabla: fijan el orden de `issues`.
    const edIssues = editorial ? editorialIssues(input.openIssues) : [];
    if (editorial) {
      const facts = pkg;
      edCtx = () => ({ pkg: facts, lint: lintCtx, issues: edIssues, openPoints: (findings?.open_points ?? []).map((p) => p.what) });
    }
    stageSeconds.facts = secs(t);

    const fallback = () => emptyDraft(profile, deterministicHeadline(pkg!, profile.scope, det), deterministicParagraph(pkg!, profile.scope, det));
    const llm = options.llm ?? null;
    if (!llm) {
      errors.push('sin cliente LLM: texto determinista');
      degraded = true;
      final = fallback();
    } else {
      const rt: RoleRuntime = {
        llm,
        retries: options.retries ?? 3,
        backoffMs: options.backoffMs ?? 3000,
        sleep: options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
        log: options.log,
      };

      // 1. Analista.
      if (profile.stages.analyst) {
        t = Date.now();
        const r = await runAnalyst(rt, profile, ctx, models.analyst, options.systemBase);
        calls.push(r.record);
        stageSeconds.analyst = secs(t);
        findings = r.value;
        if (!r.value) { degraded = true; errors.push(`analista: ${r.record.errors.at(-1) ?? 'falló'}`); }
      }

      // 2. Redactor.
      t = Date.now();
      const w = await runWriter(rt, profile, ctx, findings, models.writer, options.systemBase);
      calls.push(w.record);
      stageSeconds.writer = secs(t);
      if (!w.value) {
        degraded = true;
        errors.push(`redactor: ${w.record.errors.at(-1) ?? 'falló'}`);
        final = fallback();
      } else {
        // `issues` es posicional: un lugar por asunto abierto, ni más ni menos.
        draft1Raw = editorial ? fitIssueSlots(w.value, edIssues.length) : w.value;
        // 3a. QA código.
        t = Date.now();
        const f1 = fillDraft(draft1Raw, pkg.facts);
        draft1 = f1.filled;
        // INT-01: variación sin nivel / mejora con nivel sostenido (avisos, sobre los marcadores).
        // INT-02 (cierre): titular sin respaldo. Solo los duros van al corrector; los
        // avisos (dominio, ancla) se anotan sobre el titular enviado y no lo hacen correr.
        const h1Probs = hardHeadlineDefects(headlineDefects(draft1.headline, headlineCtx));
        codeProbs = [...f1.problems, ...lintDraft(draft1, lintCtx), ...directionLevelDefects(draft1Raw, levelCtx), ...h1Probs, ...bodyClaimDefects(draft1Raw, bodyCtx)];
        // Primera plana: cifras en la prosa, atención fuera de regla y bloques fuera de forma.
        if (edCtx) codeProbs = uniqueDefects([...codeProbs, ...editorialDefects(draft1Raw, edCtx())]);
        stageSeconds.qa_code = secs(t);

        // 3b. QA agente.
        if (profile.stages.qaAgent) {
          t = Date.now();
          const q = await runQa(rt, profile, ctx, draft1, models.qa);
          calls.push(q.record);
          stageSeconds.qa_agent = secs(t);
          if (q.value) { qaAgent = q.value; qaAgentRan = true; } else { degraded = true; errors.push(`qa: ${q.record.errors.at(-1) ?? 'falló'}`); }
        }

        // 4. Corrector: solo si hay defectos (una vuelta).
        let chosenRaw = draft1Raw;
        if (profile.stages.corrector && (qaAgent.length > 0 || codeProbs.length > 0)) {
          t = Date.now();
          const c = await runCorrector(rt, profile, ctx, findings, draft1Raw, qaAgent, codeProbs, models.corrector, options.systemBase);
          calls.push(c.record);
          stageSeconds.corrector = secs(t);
          correctorRan = true;
          if (c.value) {
            draft2Raw = editorial ? fitIssueSlots(c.value, edIssues.length) : c.value;
            chosenRaw = draft2Raw;
          } else { degraded = true; errors.push(`corrector: ${c.record.errors.at(-1) ?? 'falló'}`); }
        }

        // 5. Red de seguridad (nunca bloquea).
        t = Date.now();
        const reverted: SafetyNetLogEntry[] = [];
        if (draft2Raw) {
          draft2 = fillDraft(draft2Raw, pkg.facts).filled;
          // El corrector a veces alarga un titular que nadie señaló: si el corregido
          // rompe el largo y el del redactor estaba limpio y sin defectos del QA, se conserva este.
          const h2Long = headlineLengthDefects(draft2.headline, lintCtx);
          const h1Clean = codeLint(draft1.headline, 'titular', lintCtx).length === 0
            && headlineLengthDefects(draft1.headline, lintCtx).length === 0
            && !qaAgent.some((d) => /titular/i.test(d.where));
          if (h2Long.length && h1Clean && draft1.headline.trim()) {
            reverted.push({ action: 'titular_revertido', where: 'titular', text: draft2.headline, reasons: h2Long });
            chosenRaw = { ...chosenRaw, headline: draft1Raw.headline };
          }
        }
        // Primera plana: lo que el corrector no resolvió de las reglas editoriales
        // (cifras en la prosa, atención, forma de asuntos y días pico) lo resuelve el código.
        const ed = edCtx ? enforceEditorial(chosenRaw, edCtx()) : { draft: chosenRaw, log: [] as SafetyNetLogEntry[] };
        // Nivel: lo que el corrector no resolvió (o introdujo) lo resuelve el código.
        // Cuerpo: asunto sin nombrar, dominio sin respaldo, conteo usado como monto.
        const body = enforceBodyClaims(ed.draft, bodyCtx);
        const lvl = enforceLevelRules(body.draft, levelCtx);
        sentRaw = lvl.draft;
        const f2 = fillDraft(sentRaw, pkg.facts, { keepInvalid: true });
        // Titular: última palabra por código, lo haya escrito el redactor o el corrector.
        // El del redactor solo sirve de reemplazo si nadie le marcó nada.
        const writerUsable = !!draft2Raw
          && !codeProbs.some((d) => d.where === 'titular')
          && !qaAgent.some((d) => /titular/i.test(d.where));
        let netOpts = {};
        if (edCtx) {
          // Reemplazo del párrafo SIN cifras: el del borrador previo o el hecho del
          // hilo principal del analista, pasados por las mismas redes. Si ninguno
          // sirve, la red pone la oración mínima determinista.
          const ectx = edCtx();
          const facts = pkg.facts;
          const cleanParagraph = (text: string | null | undefined): string => {
            const p = (text ?? '').trim();
            if (!p) return '';
            const mini: Draft = { headline: '', paragraph: p, highlights: [] };
            const raw = enforceLevelRules(enforceBodyClaims(enforceEditorial(mini, ectx).draft, bodyCtx).draft, levelCtx).draft;
            const filled = fillDraft(raw, facts, { keepInvalid: true }).filled.paragraph;
            return pruneSentences(filled, 'paragraph', (x) => hardDefects(codeLint(x, 'párrafo', lintCtx)), { editorial: true }).text.trim();
          };
          const thread = findings?.threads.find((x) => x.kind !== 'reaccion_tardia_a_publicacion_anterior' && x.what.trim());
          const what = thread?.what.trim() ?? '';
          const candidates = [draft2Raw ? draft1Raw.paragraph : null, what ? (/[.!?…]$/.test(what) ? what : `${what}.`) : null];
          netOpts = {
            paragraphFallback: candidates.map(cleanParagraph).find((x) => x) ?? null,
            headlineFallback: writerUsable ? draft1.headline : null,
          };
        }
        const net = safetyNet(f2.filled, pkg, lintCtx, profile.scope, netOpts);
        const hl = enforceHeadline(net.draft, { ...headlineCtx, writerHeadline: writerUsable ? draft1.headline : null });
        final = hl.draft;
        headlineWarnings = hl.warnings;
        netLog = [
          ...reverted, ...ed.log, ...body.log, ...lvl.log, ...net.log, ...hl.log,
          ...(hl.warnings.length ? [{ action: 'aviso' as const, where: 'titular', text: final.headline, reasons: hl.warnings }] : []),
        ];
        stageSeconds.safety_net = secs(t);

        // 6. Verificador final: coteja lo que se va a enviar contra las muestras y
        // quita la oración que no se sostiene. Nunca bloquea: si falla, el correo
        // sale como estaba y el fallo queda en el archivo.
        if (profile.stages.verifier) {
          t = Date.now();
          const v = await runVerifier(rt, {
            agencyName: input.agency?.name ?? '', scope: profile.scope, pkg, facts: pkg.facts, samples: input.samples ?? null, final,
          }, models.verifier, profile.maxTokens.verifier);
          calls.push(v.record);
          if (v.value) {
            const base = final;
            const applied = applyVerifierFindings(final, v.value, {
              editorial,
              headline: {
                accepts: (h) => hardHeadlineDefects(headlineDefects(h, { ...headlineCtx, body: base })).length === 0
                  && hardDefects(lintDraft({ ...base, headline: h }, lintCtx)).every((d) => d.where !== 'titular'),
                fallback: deterministicHeadline(pkg, profile.scope, det),
              },
            });
            final = applied.draft;
            if (!stripTags(final.paragraph).trim()) {
              // En un correo editorial, lo que el verificador quitó no se repone con
              // texto sin verificar: sube a párrafo el contexto, que sí pasó la
              // verificación, y si no lo hay va la oración mínima sin cifras.
              const promoted = editorial ? (final.context ?? '').trim() : '';
              const after = stripTags(promoted).trim() ? promoted : deterministicParagraph(pkg, profile.scope, det);
              netLog.push({ action: 'parrafo_reemplazado', where: 'párrafo', text: final.paragraph, ...(editorial ? { after } : {}), reasons: [] });
              final.paragraph = after;
              if (after === promoted) final.context = '';
            }
            netLog.push(...applied.log);
            verifier = { ran: true, findings: v.value, unapplied: applied.unapplied };
          } else {
            verifier = { ran: false, findings: [], unapplied: [] };
            errors.push(`verificador: ${v.record.errors.at(-1) ?? 'falló'}`);
          }
          stageSeconds.verifier = secs(t);
        }
      }
    }

    const lintFinal = lintDraft(final, lintCtx);
    // Tras `enforceHeadline` tampoco debe quedar un titular con defecto duro.
    residual = [...hardDefects(lintFinal), ...hardHeadlineDefects(headlineDefects(final.headline, headlineCtx)), ...(sentRaw ? bodyClaimDefects(sentRaw, bodyCtx) : [])];
    // Tras `enforceLevelRules` no debe quedar ninguno; si quedara, va al archivo
    // y la comprobación diaria lo marca. Se leen del borrador con marcadores.
    const levelLeft = sentRaw ? directionLevelDefects(sentRaw, levelCtx) : [];
    warnings = [...lintFinal.filter((d) => d.severity === 'soft'), ...levelLeft, ...headlineWarnings];
    if (edCtx) {
      // Última red: ninguna oración de ausencia («no consta…») llega al correo.
      const scrubbed = scrubAbsences(final);
      if (scrubbed.removed.length) final = scrubbed.draft;
      // Primera plana: tras `enforceEditorial` no queda ningún defecto editorial
      // duro. Se comprueba sobre el borrador con marcadores que se envió (ahí se
      // ve un marcador fuera de sitio) y sobre el texto final. Los avisos de
      // forma del texto final (una viñeta sin titular, un asunto que no se
      // reconoce) quedan en el archivo.
      const edFinal = editorialDefects(final, edCtx());
      const edRaw = sentRaw ? editorialDefects(sentRaw, edCtx()) : [];
      residual = uniqueDefects([...residual, ...hardDefects(edRaw), ...hardDefects(edFinal)]);
      warnings = [...warnings, ...edFinal.filter((d) => d.severity === 'soft')];
    }
  } catch (err) {
    // Último recurso: algo inesperado (datos malformados). Texto determinista mínimo.
    degraded = true;
    errors.push(`inesperado: ${(err as Error)?.message ?? String(err)}`);
    try {
      final = pkg
        ? emptyDraft(profile, deterministicHeadline(pkg, profile.scope, det), deterministicParagraph(pkg, profile.scope, det))
        : emptyDraft(profile, `${input?.agency?.name ?? 'La agencia'}: resumen no disponible`, '');
    } catch {
      final = emptyDraft(profile, 'Resumen no disponible', '');
    }
  }

  let subject: string | null = null;
  try {
    subject = composeSubject(profile.subjectTag, input?.agency?.shortName, final.headline);
  } catch (err) {
    errors.push(`asunto: ${(err as Error)?.message ?? String(err)}`);
  }
  stageSeconds.total = secs(tAll);
  const composition: Composition = {
    composerVersion: COMPOSER_VERSION,
    promptVersion: COMPOSER_PROMPT_VERSION,
    vetoedVersion: VETOED_VERSION,
    profile: profile.id,
    dryRun,
    agency: input?.agency,
    window: input?.window,
    startedAt,
    finishedAt: now().toISOString(),
    facts: pkg?.facts ?? {},
    prevTotalsSource: pkg?.prevTotalsSource ?? null,
    samples: input?.samples ?? null,
    findings,
    draft1Raw,
    draft1,
    qa: { agentRan: qaAgentRan, agent: qaAgent, code: codeProbs },
    correctorRan,
    draft2Raw,
    draft2,
    final,
    safetyNetLog: netLog,
    ...(verifier ? { verifier } : {}),
    residualCodeProblems: residual,
    warnings,
    models: {
      ...(profile.stages.analyst ? { analyst: models.analyst } : {}),
      writer: models.writer,
      ...(profile.stages.qaAgent ? { qa: models.qa } : {}),
      ...(correctorRan ? { corrector: models.corrector } : {}),
      ...(verifier ? { verifier: models.verifier } : {}),
    },
    calls,
    stageSeconds,
    degraded,
    errors,
  };

  let archived = false;
  if (!dryRun && options.archive) {
    const t = Date.now();
    try {
      await options.archive.write(toSendLogArchive(subject, composition));
      archived = true;
    } catch (err) {
      composition.errors.push(`archivo: ${(err as Error)?.message ?? String(err)}`);
    }
    composition.stageSeconds.archive = secs(t);
  }

  return { final, headline: final.headline, subject, composition, ok: composition.errors.length === 0, degraded, archived };
}
