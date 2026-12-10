/**
 * Reglas del equipo y system prompts del motor (spec 10.3). Port de
 * `REGLAS_EQUIPO` del prototipo con la regla de AUSENCIAS que el spec añade
 * (el 10 % de defectos que quedó en el laboratorio eran casi todos ausencias).
 *
 * Los system prompts exportados van con `/* @__PURE__ *\/` para que esbuild
 * los pueda descartar en los bundles que no los usan.
 */
import { ECO_ANALYST_ROLE, HTML_INLINE_RULE, buildSystemPrompt } from '../prompts/constitution';
import { LITERAL_VERBS, VETOED_PHRASES } from './vetoed';

/**
 * Versión de los prompts del motor; se archiva con cada composición. Súbela
 * en CADA cambio de un prompt (reglas, addenda, tareas de rol) para que las
 * composiciones archivadas se distingan.
 *   v1.0  paridad del laboratorio (corridas r1–r4).
 *   v1.1  el semanal tiene su propio addendum (el correo llega el viernes por
 *         la tarde, no a las 6 AM); el diario no cambia.
 *   v1.2  INT-01: bloques «NIVEL SOSTENIDO» y «ASUNTOS ABIERTOS» en el
 *         contexto y regla de nivel en redactor, QA y corrector.
 *   v1.3  INT-02: ayuda del corrector para `direccion_contradice_cifra`.
 *   v1.4  INT-02 (cierre): ayuda del corrector para los defectos del titular
 *         (ausencia, superlativo y dirección sin respaldo).
 *   v1.5  INT-02 (cierre): ayuda del corrector para los defectos del cuerpo.
 *   v1.6  INT-02 (cierre): verificador final contra las menciones.
 *   v2.0  «Primera plana» (dic 2026): los perfiles de correo (`daily` y
 *         `weekly`) pasan a modo editorial. El titular es el protagonista y la
 *         prosa deja las cifras: cuenta qué pasó, quién lo dijo y qué sigue
 *         abierto. Bloques nuevos (bajada, contexto, atención prioritaria,
 *         asuntos y días pico), regla de cifras propia, excepción única a la
 *         regla 07 para `attention`, `open_points` en el analista y tareas nuevas
 *         de redactor, QA, corrector y verificador. Los perfiles de la web
 *         (`overview`, `scorecard`, `light`) NO cambian: mismos prompts y
 *         mismos esquemas (lo fija `frozen-profiles.test.ts`).
 */
export const COMPOSER_PROMPT_VERSION = 'composer-prompts-v2.1';
/**
 * Versión del motor (columna `composer_version`, varchar(24)).
 *   2.0.0  modo editorial en los perfiles de correo: campos nuevos del
 *          borrador, QA por código `cifra_en_prosa`, atención todo o nada,
 *          asuntos posicionales y reemplazos deterministas sin cifras.
 *   2.1.0  verificador final: corrige el titular señalado (corrección mínima
 *          o determinista) y quita la oración que dependía de una quitada
 *          también fuera del modo editorial.
 */
export const COMPOSER_VERSION = 'composer-2.1.0';

/** Regla CIFRAS del equipo en los perfiles de la web: toda cifra sale de un marcador. */
const TEAM_FIGURES_RULE = '- CIFRAS: no escribas cifras propias. Todo número sale de un marcador {{id}} de la lista de hechos. No cuentes comentarios a ojo («al menos seis», «decenas»): usa «un usuario», «algunos» (2 o más), «varios» (3 o más), «muchos» (solo si la muestra lo respalda con 8 o más) según las muestras citadas, o un marcador de hechos.';

/**
 * Regla CIFRAS de los correos «Primera plana» (perfiles editoriales). Ocupa el
 * lugar de la regla CIFRAS del equipo: en estos correos el texto no cita el
 * paquete de hechos.
 */
export const EDITORIAL_FIGURES_RULE = '- CIFRAS: el lector ya ve las cifras en las tarjetas, las tablas y la gráfica del correo. El texto NO escribe conteos de menciones, porcentajes ni el nivel a 14 y 28 días, y NO compara volúmenes entre días, semanas, tópicos o sentimientos («subió», «bajó», «más que», «menos que», «el doble», «la mitad», «el día de más menciones», «el día de menos menciones»). Tampoco dice que algo «dominó», «concentró» o «acaparó» la conversación. No uses marcadores {{id}} en ningún bloque (única excepción: el bloque comparison del correo semanal, con UNO como máximo por ítem). La única cifra que se escribe es la que ES el hecho que se cuenta y aparece en el texto de las muestras (trece medidas firmadas, siete alcaldías, más de 30 organizaciones, la Ley 239-2026, un contrato de 2.5 millones), además de las fechas; escríbela tal como está en la muestra. Un conteo de menciones nunca se presenta como cantidad del hecho. No cuentes comentarios a ojo («al menos seis», «decenas»): usa «un usuario», «algunos» (2 o más), «varios» (3 o más), «muchos» (solo si la muestra lo respalda con 8 o más) según las muestras citadas.';

export function buildTeamRules(opts: { editorial?: boolean } = {}): string {
  return `REGLAS DE ESTILO Y VERDAD DEL EQUIPO (aplican a todos los roles):
- Verbos LITERALES: usa verbos que describan lo que la fuente dijo o hizo (${LITERAL_VERBS.join(', ')}). PROHIBIDO: verbos de fuerza o metáforas (${VETOED_PHRASES.slice(0, 24).join(', ')}...) y cualquier figura (frente, flanco, ola, tormenta, pulso).
- No atribuyas intención ni estrategia (no «busca», «pretende», «se deslinda», «traslada la carga») a menos que la fuente lo diga con esas palabras; si la fuente dice que algo «queda en manos de», di eso.
- FECHAS: un comentario pertenece al día en que se escribió, pero responde a una publicación que tiene su propia fecha. Si la publicación original tiene más de 2 días, es una REACCIÓN TARDÍA a esa publicación: NO la cuentes como noticia del día ni digas que la agencia «publicó» algo ese día; di de qué fecha es la publicación. Si la fecha de la publicación original es desconocida, no la presentes como noticia del día. Cada fecha que escribas sale del «escrito el» de las muestras que citas (o de la publicación original, si hablas de ella); en un rango («entre el X y el Y») X e Y son el primer y el último día de esas muestras; si no estás seguro, di «durante la semana» o nombra solo el día que sí consta.
${opts.editorial ? EDITORIAL_FIGURES_RULE : TEAM_FIGURES_RULE}
- NOVEDAD: no digas que algo «apareció», «no existía» o «se apagó» salvo que las muestras con fecha lo demuestren.
- AUSENCIAS Y EXCLUSIVIDAD: no afirmes que algo NO ocurrió o faltó («no hubo cobertura», «no hubo noticias nuevas», «sin críticas», «ningún medio», «no generó reacciones», «nadie respondió») ni que algo fue lo ÚNICO o casi todo («la única actividad», «solo se habló de», «giró casi por completo en torno a», «la mayoría de las N menciones») salvo que un hecho del paquete lo respalde (por ejemplo, un conteo en cero o un total). Las muestras son una selección: que algo no aparezca en ellas no prueba que no ocurrió. Cuenta lo que sí pasó.
- TITULAR: usa el verbo y las palabras de la fuente («dijo que no renunciará», «pidió documentos»). No le añadas matices de juicio ni intensidad que la fuente no dijo («por su cuenta», «niega responsabilidad», «reveló», «destapó», «de lleno»). Si dudas entre dos verbos, elige el más neutro de la lista de verbos literales.
- ATRIBUCIÓN: di quién lo dijo usando solo autor/página de las muestras. Una crítica que cita a un tercero se atribuye a ese tercero.
- Coherencia: titular, párrafo, viñetas e insights no pueden contradecirse (si hay quejas, el titular no puede decir «sin críticas»).
- Una publicación de la propia agencia no se evalúa a sí misma; los comentarios a ella son reacciones de ciudadanos.
`;
}

export const COMPOSER_TEAM_RULES = /* @__PURE__ */ buildTeamRules();
/** Reglas del equipo de los perfiles editoriales (correos): las mismas, con la regla de cifras del correo. */
export const COMPOSER_TEAM_RULES_EDITORIAL = /* @__PURE__ */ buildTeamRules({ editorial: true });

/** Reglas del equipo que le tocan a un perfil: las del correo si es editorial; si no, las de siempre. */
export function teamRulesFor(shape?: { editorial?: boolean } | null): string {
  return shape?.editorial ? COMPOSER_TEAM_RULES_EDITORIAL : COMPOSER_TEAM_RULES;
}

/**
 * Adendas de los correos «Primera plana» (van bajo «REGLAS PROPIAS DE ESTE
 * TEXTO», después de la constitución). La constitución no se toca: aquí se
 * dice cómo se cumplen sus reglas 01 y 02 en un correo que no cita cifras y
 * cuál es la única excepción a la regla 07 («se describe, no se recomienda»).
 */
const EDITORIAL_ADDENDA = `
- EL TITULAR VA PRIMERO. El correo abre con el titular y su bajada; siguen el
  hecho principal, su contexto y los demás hechos. El texto cuenta QUÉ PASÓ,
  QUIÉN LO DIJO y QUÉ SIGUE ABIERTO.
- REGLAS 01 Y 02 EN ESTE CORREO: se cumplen SIN «cifra de apoyo». Las cifras
  ya están en las tarjetas, las tablas y la gráfica del mismo correo, así que
  aquí un hecho no se sostiene con un conteo: se sostiene con quién lo dijo y
  qué día. Los ejemplos de esas reglas que citan menciones, porcentajes o «el
  día con menos menciones» no aplican a este correo.
- EXCEPCIÓN ÚNICA A LA REGLA 07: el bloque attention («Atención prioritaria
  sugerida») es el ÚNICO que puede sugerir, y solo así: una o dos oraciones
  que empiezan con un infinitivo («Tener a mano…», «Confirmar…»,
  «Precisar…») y dicen qué dato o qué posición conviene tener a mano frente a
  un señalamiento, una pregunta, un plazo o una decisión pendiente que consta
  en las menciones, nombrándolo. No evalúa a nadie, no dice que algo es grave
  o urgente y no predice qué va a pasar. Si las menciones no traen ninguno, el
  bloque va vacío. En TODOS los demás bloques la regla 07 sigue intacta: se
  describe, no se recomienda.
- <strong>…</strong> se usa solo para abrir cada viñeta con su titular
  (bloques highlights y comparison). Ninguna otra etiqueta HTML, ningún
  markdown, ninguna viñeta dentro de los campos de texto.
- No repitas entre bloques el mismo hecho con otras palabras. Si dos bloques
  cuentan lo mismo, uno de los dos sobra: entrega menos. Un bloque sin nada
  que contar va vacío.
`;

const EMAIL_ADDENDA = `
- Estos textos van dentro de un correo que el lector abre en el teléfono a las
  6 de la mañana. Cada oración tiene que ganarse el espacio.
${EDITORIAL_ADDENDA.trim()}
`;

const WEEKLY_EMAIL_ADDENDA = `
- Estos textos van dentro del correo semanal, que el lector abre en el
  teléfono el viernes por la tarde. Cada oración tiene que ganarse el espacio.
${EDITORIAL_ADDENDA.trim()}
`;

const WEB_ADDENDA = `
- Estos textos se leen en el dashboard de ECO, junto a los gráficos del mismo
  periodo. No repitas lo que el gráfico ya dice: explica qué pasó y quién lo dijo.
- ${HTML_INLINE_RULE}
- No repitas entre bloques el mismo hecho con otras palabras.
`;

/** Base del system prompt del correo diario («Primera plana»: constitución + adendas editoriales). */
export const COMPOSER_EMAIL_SYSTEM_BASE = /* @__PURE__ */ buildSystemPrompt(ECO_ANALYST_ROLE, EMAIL_ADDENDA);
/** Base del system prompt del correo semanal (comparativo del viernes). */
export const COMPOSER_WEEKLY_EMAIL_SYSTEM_BASE = /* @__PURE__ */ buildSystemPrompt(ECO_ANALYST_ROLE, WEEKLY_EMAIL_ADDENDA);
/** Base del system prompt de las superficies web (Overview, Scorecard, KPI, tópicos). */
export const COMPOSER_WEB_SYSTEM_BASE = /* @__PURE__ */ buildSystemPrompt(ECO_ANALYST_ROLE, WEB_ADDENDA);

/** System del QA: sin la constitución (otro rol, otra familia de modelo). */
export const COMPOSER_QA_SYSTEM =
  'Eres el QA de un equipo que redacta correos de monitoreo de conversación pública para agencias de Puerto Rico. Eres estricto y concreto: señalas SOLO defectos reales, con cita textual y arreglo. No reescribes el texto.';

export const ROLE_SUFFIX = {
  analyst: 'Tu rol: ANALISTA. No redactas el correo: extraes hallazgos verificables.',
  writer: 'Tu rol: REDACTOR. Solo usas los hallazgos, los hechos y las muestras dadas.',
  corrector: 'Tu rol: CORRECTOR. Corriges solo lo señalado, sin cambiar lo que está bien.',
} as const;
