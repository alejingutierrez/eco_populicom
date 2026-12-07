/**
 * Perfiles por superficie (spec 10.6). Todas usan el mismo motor; el perfil
 * fija el esquema de salida, las etapas, las muestras y las reglas de largo.
 *
 * Las tareas de `daily` son las del prototipo (agents.py) sin cambios de
 * fondo; las de los demás perfiles siguen el mismo molde.
 */
import { COMPOSER_EMAIL_SYSTEM_BASE, COMPOSER_WEB_SYSTEM_BASE, COMPOSER_WEEKLY_EMAIL_SYSTEM_BASE } from './prompts';
import type { DraftShape } from './schemas';
import { BODY_DEFECT_HELP } from './body-check';
import { EDITORIAL_DEFECT_HELP } from './editorial';
import { HEADLINE_DEFECT_HELP } from './headline-check';
import { LEVEL_DEFECT_HELP } from './interpretation';
import type { ComposerRole } from './types';

export type ComposerProfileId = 'daily' | 'weekly' | 'overview' | 'scorecard' | 'light';

export interface ComposerProfile {
  id: ComposerProfileId;
  /** Etiqueta del asunto (`Diario` → `[Diario]`); null si la superficie no es un correo. */
  subjectTag: string | null;
  /** `day`: resume el último día con contexto del periodo; `period`: resume la ventana entera. */
  scope: 'day' | 'period';
  shape: DraftShape;
  stages: {
    analyst: boolean;
    qaAgent: boolean;
    /** El corrector corre solo si hay defectos (agente o código). */
    corrector: boolean;
    /** Verificador final: coteja el texto que se va a enviar contra las muestras y quita lo que no se sostiene. */
    verifier?: boolean;
  };
  includeTodaySamples: boolean;
  systemBase: string;
  analystTask: string;
  writerTask: string;
  qaTask: string;
  correctorTask: string;
  maxTokens: Record<ComposerRole, number>;
}

const QA_TASK = `

TAREA (rol QA): revisa cada oración contra las muestras, sus fechas y la lista de hechos. Busca: cifras que no coinciden; cuantificadores que las muestras no respaldan (muchos, la mayoría, casi todos, al menos N; «varios» pide 3 o más muestras, «muchos» 8 o más); atribuciones a quien no lo dijo; días o fechas mal puestos, sobre todo una reacción a una publicación vieja contada como noticia del día; novedades que no se demuestran; afirmaciones de AUSENCIA («no hubo», «sin críticas», «ningún medio») o de EXCLUSIVIDAD («la única», «solo», «casi por completo», «la mayoría») que ningún hecho respalda; verbos dramáticos, figuras, intención atribuida o un titular que añade matices de juicio que la fuente no dijo; contradicciones entre titular, párrafo, viñetas e insights; y, si los hechos traen level_*, una variación («sube», «baja») sin el nivel a 14 y 28 días en su mismo bloque, o una afirmación de que la situación mejora, se calma o va bajando cuando el contexto dice «¿Nivel sostenido? SÍ» (tipo 'contradiccion'). Si no hay defectos, devuelve lista vacía.`;

const CORRECTOR_TASK = '\n\nTAREA (rol CORRECTOR): devuelve el borrador completo con esos defectos corregidos (mismos campos, cifras solo con marcadores {{id}}). Si una frase no se puede respaldar, elimínala en lugar de suavizarla. El titular sigue en 16 palabras y 100 caracteres como máximo. No cambies fechas, autores ni cifras que no te señalaron; si al corregir mueves una afirmación, verifica su fecha contra el «escrito el» de las muestras.' + LEVEL_DEFECT_HELP + HEADLINE_DEFECT_HELP + BODY_DEFECT_HELP;

/**
 * QA de los correos «Primera plana». Revisa lo de siempre contra las muestras
 * y, en lugar de pedir el nivel junto a cada variación, marca la cifra en la
 * prosa y la sugerencia fuera de `attention`.
 */
const qaTaskEditorial = (weekly: boolean) => `

TAREA (rol QA): revisa cada oración contra las muestras, sus fechas y la lista de hechos. Busca: cuantificadores que las muestras no respaldan (muchos, la mayoría, casi todos, al menos N; «varios» pide 3 o más muestras, «muchos» 8 o más); atribuciones a quien no lo dijo; días o fechas mal puestos, sobre todo una reacción a una publicación vieja contada como noticia del día; novedades que no se demuestran; afirmaciones de AUSENCIA («no hubo», «sin críticas», «ningún medio») o de EXCLUSIVIDAD («la única», «solo», «casi por completo», «la mayoría») que ningún hecho respalda; verbos dramáticos, figuras, intención atribuida o un titular que añade matices de juicio que la fuente no dijo; y contradicciones entre el titular, la bajada, el párrafo, el contexto, las viñetas y los insights.

Este correo tiene además reglas propias:
- CIFRAS EN LA PROSA (tipo 'cifra_en_prosa'): el correo muestra las cifras en sus tarjetas, sus tablas y su gráfica. Ningún bloque escribe conteos de menciones, porcentajes ni el nivel a 14 y 28 días, ni compara volúmenes entre días, semanas, tópicos o sentimientos («subió», «bajó», «más que», «el día con más menciones»); tampoco dice que algo «dominó», «concentró» o «acaparó» la conversación.${weekly ? ' Única excepción: cada ítem de la COMPARACIÓN puede llevar UNA cifra.' : ''} NO es defecto la cifra que es el hecho mismo y aparece en las muestras (trece medidas firmadas, la Ley 239-2026, un contrato de 2.5 millones) ni una fecha; si esa cifra no coincide con la muestra, es tipo 'cifra'.
- SUGERENCIAS (tipo 'recomendacion'): el único bloque que puede sugerir es ATENCIÓN, y ahí SÍ es correcto que diga qué dato o qué posición conviene tener a mano («Tener a mano…», «Confirmar…», «Precisar…»): eso no es defecto. Marca la ATENCIÓN solo si no nombra un señalamiento, una pregunta, un plazo o una decisión pendiente que conste en las muestras; si no empieza con un infinitivo; si evalúa a alguien, dice que algo es grave o urgente, o predice qué va a pasar. En los demás bloques marca cualquier sugerencia, recomendación o juicio propio («conviene», «se debería», «hay que», «es importante que», «urge»).
- ASUNTOS: cada línea habla del asunto abierto que está en ese mismo lugar de la lista ASUNTOS ABIERTOS y dice, en pocas palabras, un punto que queda sin resolver según las muestras (tipo 'sin_respaldo' si no consta; tipo 'otro' si habla de otro asunto o si describe cuánto se habló del asunto en vez de un punto pendiente). Si el asunto no deja nada pendiente, el arreglo es dejar esa línea vacía, no inventarle un punto.
- DÍAS PICO: cada línea cuenta un hecho que las muestras escritas ESE día muestran (tipo 'fecha_o_dia' si el hecho es de otro día; 'sin_respaldo' si no consta).
- MAQUINARIA Y PARTICULARES (tipo 'otro'): el texto no habla de «las muestras», «las menciones analizadas» ni de cómo se hizo el correo, y no nombra a un ciudadano particular ni lo cita por su usuario (se dice «un usuario en Facebook»).
- VIÑETAS${weekly ? ' Y COMPARACIÓN' : ''}: el titular entre <strong> de cada ítem dice lo mismo que el texto que le sigue y que las muestras (tipo 'contradiccion' si no).
- NIVEL: si el contexto dice «¿Nivel sostenido? SÍ», ninguna afirmación de que la situación mejora, se calma o va bajando (tipo 'contradiccion').
Cada entrada de la lista es un defecto con su arreglo: no anotes un bloque para decir que está bien. Si no hay defectos, devuelve lista vacía.`;

/** Ayuda del corrector para los defectos de INT-01 e INT-02 en un correo editorial (sin mandar la variación al párrafo ni pedir marcadores). */
const CODE_DEFECT_HELP_EDITORIAL = `
- defecto de código 'titular_ausencia_sin_respaldo': el titular afirma que algo NO pasó («sin críticas», «sin generar reacciones», «sin noticias nuevas», «ningún medio») y ningún hecho lo respalda con un conteo en cero. Reescribe el titular contando lo que SÍ pasó, con sujeto y verbo literal. No lo sustituyas por otra ausencia.
- defecto de código 'titular_superlativo_sin_respaldo': el titular dice que algo fue lo único, lo más o lo menos de un periodo, o le da al día una posición en la semana. Quita esa comparación y cuenta el hecho.
- defecto de código 'titular_direccion_contra_cifra': el titular dice que el volumen, las menciones o las críticas suben o bajan. Quita el verbo de dirección y cuenta el hecho: en este correo las variaciones van en las tarjetas, no en el texto.
- defecto de código 'mejora_con_nivel_sostenido': el nivel de negatividad es sostenido y ese bloque dice que la situación mejora, se calma o va bajando. Quita esa afirmación.
- defecto de código 'dominio_sin_respaldo': el bloque dice que algo concentró «la mayor parte», «la mayoría» o «el mayor volumen» de la negatividad, de las críticas o de las positivas, o habla del peso de algo en la conversación («dominó la conversación», «las menciones giraron en torno a», «la semana estuvo marcada por»). Quita esa frase y cuenta el hecho: quién dijo o hizo qué. Si sin esa frase el bloque no cuenta nada nuevo, elimínalo.
- defecto de código 'asunto_sin_nombre' o 'marcador_como_monto': ese bloque usa un marcador de un asunto sin nombrarlo, o un marcador como si fuera dinero. Quita el marcador; un monto se escribe como aparece en las muestras.
- defecto de código 'direccion_contradice_cifra': el texto dice que algo sube y su marcador dice que baja, o al revés. Quita la variación.`;

const correctorTaskEditorial = (weekly: boolean) => `

TAREA (rol CORRECTOR): devuelve el borrador completo con esos defectos corregidos (los mismos campos; los ítems de issues no cambian de lugar: si uno no se sostiene, deja una cadena vacía en su sitio). Si una frase no se puede respaldar, elimínala en lugar de suavizarla; si un bloque queda sin nada que contar, déjalo vacío. No añadas cifras ni marcadores {{id}}${weekly ? ' (única excepción: UN marcador como máximo por ítem de comparison)' : ''}. El titular sigue en 16 palabras y 100 caracteres como máximo. Cada ítem de highlights${weekly ? ' y de comparison' : ''} conserva su titular inicial entre <strong>…</strong>. No cambies fechas, autores ni hechos que no te señalaron; si al corregir mueves una afirmación, verifica su fecha contra el «escrito el» de las muestras.` + EDITORIAL_DEFECT_HELP + CODE_DEFECT_HELP_EDITORIAL;


/**
 * Lo que el analista añade en los perfiles editoriales: los puntos pendientes
 * (lo único en que puede apoyarse `attention`) y la fecha de cada hallazgo (lo
 * único en que pueden apoyarse `context` y `peaks`).
 */
const ANALYST_EDITORIAL = `
- 'open_points': lo que alguien dejó planteado en las muestras del periodo y pide una respuesta, un dato o una decisión: un señalamiento concreto, una pregunta, un plazo con fecha, una decisión anunciada como pendiente. Para cada uno: 'what' (quién señaló, preguntó, puso el plazo o debe decidir, y qué), 'evidence' (los ids de muestra), 'who_said' y 'dates' (el día de la muestra). Solo los que se leen en las muestras; si una muestra posterior trae la respuesta, ya no es un punto pendiente. Si no hay ninguno, lista vacía: no los supongas.
- FECHAS DE LOS HALLAZGOS: pon en 'dates' (y en 'origin_day' de los hilos que vienen de antes) el día exacto de cada hallazgo, como aparece en «escrito el». El redactor solo puede fechar, poner en contexto o atribuir a un día pico lo que tú fechas. Si el contexto trae DÍAS PICO, incluye para cada uno de esos días un hallazgo con su fecha cuando las muestras escritas ese día muestren qué pasó.
- Las cifras de HECHOS son contexto: no las copies en 'what'.`;

const ANALYST_DAY = `

TAREA (rol ANALISTA): agrupa lo que pasó el día en hilos (threads) y lo de la semana por sentimiento (week). Para cada hilo/hallazgo:
- 'what': una oración literal (qué dijo o hizo quién), sin cifras propias (si hace falta una cifra, nombra el id del hecho en fact_ids).
- 'evidence': los ids de muestra ([D3], [N2]...) que lo sostienen. Solo cuenta como evidencia una muestra que de verdad lo diga.
- 'kind': si las muestras de un hilo son comentarios a una publicación de más de 2 días, es 'reaccion_tardia_a_publicacion_anterior' y 'origin_day' es la fecha de esa publicación. Si el día solo tiene eso, dilo en 'tone_of_day' (por ejemplo, día tranquilo con reacciones tardías).
- 'who_said': autor o página tal como aparece en las muestras.
- week: 1 a 3 hallazgos por sentimiento; si el sentimiento de ECO de una muestra no coincide con su texto, no la uses como evidencia de ese sentimiento.
- 'cautions': cosas que el redactor no debe afirmar (por ejemplo, novedades o ausencias que las muestras no demuestran).${ANALYST_EDITORIAL}`;

const ANALYST_PERIOD = `

TAREA (rol ANALISTA): agrupa lo que pasó en el periodo en hilos (threads) y resume por sentimiento (week). Para cada hilo/hallazgo:
- 'what': una oración literal (qué dijo o hizo quién), sin cifras propias (si hace falta una cifra, nombra el id del hecho en fact_ids).
- 'evidence': los ids de muestra ([N2], [P4]...) que lo sostienen. Solo cuenta como evidencia una muestra que de verdad lo diga.
- 'kind': si las muestras de un hilo son comentarios a una publicación anterior al día en que se escribieron por más de 2 días, es 'reaccion_tardia_a_publicacion_anterior' y 'origin_day' es la fecha de esa publicación.
- 'who_said': autor o página tal como aparece en las muestras.
- week: 1 a 3 hallazgos por sentimiento; si el sentimiento de ECO de una muestra no coincide con su texto, no la uses como evidencia de ese sentimiento.
- 'cautions': cosas que el redactor no debe afirmar (novedades, ausencias o cambios contra el periodo previo que los hechos no demuestran).`;

/** Analista del semanal: el de periodo de siempre más los puntos pendientes y las fechas. */
const ANALYST_PERIOD_EDITORIAL = ANALYST_PERIOD + ANALYST_EDITORIAL;

/** INT-01: regla de nivel y de asuntos abiertos, común a redactor, QA y corrector. */
export const LEVEL_AND_ISSUES_RULE = `

NIVEL Y ASUNTOS (aplica si los hechos traen marcadores level_* o issue_*):
- Cada bloque (párrafo, viñeta, insight, ítem de comparación) que diga que el volumen, las menciones, un sentimiento o un indicador sube o baja lleva en ese mismo bloque el nivel a 14 y a 28 días con {{level_14_neg_pct}} y {{level_28_neg_pct}}. Con un bloque basta: no repitas la variación en otros bloques para no repetir el nivel. El titular no lleva cifras ni nivel.
- Si el contexto dice «¿Nivel sostenido? SÍ», no digas en ningún bloque (tampoco en el titular) que la conversación, la crítica o la situación mejora, se calma, cede, pierde fuerza o va bajando. Puedes decir que el volumen bajó, con su marcador y el nivel al lado.
- Si lo que cuentas pertenece a un asunto abierto, di cuántos días lleva abierto con su marcador issue_N_days_open y no lo presentes como nuevo si lleva más de tres. No copies la tabla de asuntos: el correo ya la muestra.`;

/**
 * «Primera plana» (dic 2026): regla de cifras de los correos, tal como la lee
 * el redactor al pie de su tarea. Las cifras viven en las tarjetas, las tablas
 * y la gráfica; la prosa cuenta qué pasó, quién lo dijo y qué sigue abierto.
 */
const EDITORIAL_FIGURES_TASK = `REGLA DE CIFRAS (todos los bloques):
- El lector ya ve las cifras en las tarjetas, las tablas y la gráfica del correo. El texto no escribe conteos de menciones, porcentajes ni el nivel a 14 y 28 días, y no compara volúmenes entre días, semanas, tópicos o sentimientos («subió», «bajó», «más que», «menos que», «el doble», «la mitad», «el día de más menciones», «el día de menos menciones»). Tampoco dice que algo «dominó», «concentró» o «acaparó» la conversación.
- La única cifra que cabe es la que ES el hecho que se cuenta y aparece en el texto de las muestras (trece medidas firmadas, siete alcaldías, más de 30 organizaciones, la Ley 239-2026, un contrato de 2.5 millones), además de las fechas. Escríbela como está en la muestra. Nunca un conteo de menciones presentado como cantidad del hecho.`;

/** Regla de nivel de los correos editoriales: sin el nivel en la prosa; solo queda «no se calma». */
const EDITORIAL_LEVEL_RULE = '- NIVEL: si el contexto dice «¿Nivel sostenido? SÍ», ningún bloque (tampoco el titular) dice que la conversación, la crítica o la situación mejora, se calma, cede, pierde fuerza o va bajando.';

/** Convención de las viñetas: el render separa el titular inicial del texto. */
const LEAD_CONVENTION = 'Cada ítem abre con su titular entre <strong>…</strong> (4 a 9 palabras, con sujeto y verbo literal, sin punto final) y sigue con 1 o 2 oraciones completas. El titular cuenta el hecho (quién hizo o dijo qué), no que un medio lo publicó. Forma: «<strong>El Senado citó al secretario</strong> La comisión lo citó a una vista pública el martes 8, según informó El Vocero.»';

/**
 * Cómo se escribe para que el texto aguante la revisión: cada bloque dice
 * quién lo informó, así que la atribución tiene que ser exacta, y cada oración
 * tiene que poder leerse sola (si el verificador quita una, la que sigue no
 * puede quedar coja).
 */
const EDITORIAL_CRAFT_RULES = `CÓMO SE ESCRIBE:
- UNA MUESTRA, UNA ORACIÓN: cada oración que atribuye o fecha algo sale de UNA sola muestra: el autor o la página de esa muestra, su «escrito el» y lo que esa muestra dice. Antes de escribir «X informó que…», vuelve a la muestra de X y comprueba que dice eso. No combines dos muestras en una oración ni hagas listas de medios («según El Vocero, Metro y Radio Isla»): cada uno contó una parte distinta y la lista le atribuye a todos lo que dijo uno.
- EL DÍA: «escrito el» es el día en que se publicó la muestra. Di «El Vocero informó el martes 1 que…»; no digas que el hecho pasó el martes 1 salvo que la muestra lo diga.
- QUIÉN LO DIJO: quien reseña lo que otro dijo no es quien lo dijo. No le añadas a nadie un cargo, un oficio o un papel que su muestra no dice («encabezado por», «páginas deportivas»).
- QUIÉN SE NOMBRA: los medios, las instituciones y las personas públicas, con su nombre. A un ciudadano particular (quien comenta una publicación de la agencia) no se le nombra ni se le cita por su usuario: «un usuario en Facebook», «una artesana».
- CADA ORACIÓN SE ENTIENDE SOLA: repite el sujeto en lugar de apoyarte en la oración anterior. La atribución va dentro de la oración del hecho («…, informó El Vocero»), nunca en una oración aparte («Lo informaron…»). No empieces una oración con «También», «Además», «Ese mismo día», «Por su parte» ni «Lo…».
- La bajada puede adelantar en una frase un hecho que después desarrolla una viñeta; fuera de eso, ningún hecho se repite entre bloques.`;

/** Bloques que el Diario y el Semanal escriben igual. */
const EDITORIAL_SHARED_BLOCKS = `- attention («Atención prioritaria sugerida»): 1 o 2 oraciones, máximo 35 palabras, que dicen qué dato o qué posición conviene tener a mano. Solo puede apoyarse en UN punto de la lista open_points de los hallazgos (un señalamiento, una pregunta, un plazo o una decisión pendiente que consta en las muestras), no en otro que tú veas: nómbralo con sus palabras (quién lo planteó y qué). Empieza con un infinitivo («Tener a mano…», «Confirmar…», «Precisar…»). No evalúa a nadie, no dice que algo es grave o urgente, no predice. Si open_points está vacío, cadena vacía.
- issues: si el contexto trae ASUNTOS ABIERTOS, una línea por asunto EN EL MISMO ORDEN de esa lista (hasta 3), con la forma «Tema: punto que sigue abierto». El tema va en 2 a 5 palabras que entienda alguien de fuera y que dejen reconocer el asunto («Salida de LUMA», no el nombre interno del asunto). El punto, en 4 a 10 palabras, dice qué queda sin resolver según las muestras («quién operará la red durante la transición»); no dice cuánto se habló del asunto ni quién lo cubrió. Escríbelo en afirmativo, como lo plantean las fuentes («costo de anular la extensión del contrato»): nunca «no consta», «no se informó», «sin» ni ninguna otra forma de decir que algo falta o no ocurrió. Sin cifras. Si un asunto no deja nada pendiente (por ejemplo, la reseña de un evento) o no hay nada que decir de él, deja una cadena vacía ("") en su lugar: no escribas «sin punto pendiente» y no corras los demás. Sin asuntos, lista vacía.
- peaks: hasta 3 líneas, una por cada día de la lista DÍAS PICO, con la forma «Martes 1: qué pasó ese día» (el día de la semana y el número, copiados de la lista; verbo en presente; UN solo hecho en una oración de 20 palabras como máximo; sin cifras). Solo si las muestras escritas ESE día muestran qué pasó; si no, omite ese día.`;

const WRITER_DAILY = `

TAREA (rol REDACTOR): escribe el correo del día en UNA sola pasada, para que todos los bloques cuenten una misma historia sin repetirse. El lector entra por el titular. Cuenta QUÉ PASÓ, QUIÉN LO DIJO y QUÉ SIGUE ABIERTO.

${EDITORIAL_FIGURES_TASK}
- No uses marcadores {{id}} en ningún bloque.

${EDITORIAL_CRAFT_RULES}

BLOQUES:
- headline: titular con sujeto y verbo literal, máximo 16 palabras y 100 caracteres, sin cifras ni dramatismo. Cuenta el hecho principal del día y su sujeto es quien hizo o dijo ese hecho, no el medio que lo publicó; si el día solo tuvo reacciones tardías a una publicación anterior, el titular lo dice con la fecha de esa publicación.
- deck (bajada): 1 o 2 oraciones, máximo 40 palabras, con el segundo y el tercer hecho del día. No repite el titular.
- paragraph: 2 o 3 oraciones con el hecho principal (cada una respaldada por una muestra, para que ninguna se caiga en la verificación): qué pasó, dónde y quién lo informó (el medio, como aparece en las muestras).
- context: 1 o 2 oraciones con lo que venía de antes y ayuda a entender el hecho principal: qué lo originó, quién había hablado ya, qué respondió la otra parte; cada cosa con su día. Máximo 50 palabras. Empieza por el hecho («El martes 1, el Senado…»), no por «Durante la semana», «La semana estuvo marcada por» ni «La conversación giró en torno a». Solo de hallazgos con fecha. Si las muestras no lo dan, cadena vacía.
- highlights: 2 o 3 hechos MÁS del día, distintos del principal, con quién los informó. ${LEAD_CONVENTION}
- insights: lo que se dijo en los 7 días, por tono (negative, neutral, positive): 1 o 2 ítems por tono. Cada ítem es UNA sola oración con una sola voz: quién dijo qué y qué día (con la fecha de la publicación cuando sea una reacción a una publicación). Un tono sin nada que contar va con lista vacía: no lo rellenes con el nivel ni con conteos.
${EDITORIAL_SHARED_BLOCKS}
${EDITORIAL_LEVEL_RULE}
Responde con la herramienta.`;

const WRITER_WEEKLY = `

TAREA (rol REDACTOR): escribe el correo semanal en UNA sola pasada, para que todos los bloques cuenten una misma historia sin repetirse. El lector entra por el titular. Cuenta QUÉ PASÓ en la semana, QUIÉN LO DIJO y QUÉ SIGUE ABIERTO.

${EDITORIAL_FIGURES_TASK}
- No uses marcadores {{id}} en ningún bloque. Única excepción: cada ítem de comparison puede llevar UN marcador como máximo.

${EDITORIAL_CRAFT_RULES}

BLOQUES:
- headline: titular de la semana con sujeto y verbo literal, máximo 16 palabras y 100 caracteres, sin cifras ni dramatismo. Nombra el hecho central de la semana; su sujeto es quien hizo o dijo ese hecho, no el medio que lo publicó.
- deck (bajada): 1 o 2 oraciones, máximo 40 palabras, con el segundo y el tercer hecho de la semana. No repite el titular.
- paragraph: 2 o 3 oraciones con lo central de la semana y quién lo dijo (la persona o el medio, como aparece en las muestras), con su día.
- context: 1 o 2 oraciones con lo que venía de antes y ayuda a entender lo central: qué lo originó, quién había hablado ya, qué respondió la otra parte; cada cosa con su día. Máximo 50 palabras. Empieza por el hecho («El martes 1, el Senado…»), no por «Durante la semana», «La semana estuvo marcada por» ni «La conversación giró en torno a». Solo de hallazgos con fecha. Si las muestras no lo dan, cadena vacía.
- highlights: 3 o 4 hechos de la semana, distintos del central, con quién los informó y qué día. ${LEAD_CONVENTION}
- insights: lo que se dijo en la semana, por tono (negative, neutral, positive): 1 o 2 ítems por tono. Cada ítem es UNA sola oración con una sola voz: quién dijo qué y qué día (con la fecha de la publicación cuando sea una reacción a una publicación). Un tono sin nada que contar va con lista vacía: no lo rellenes con el nivel ni con conteos.
- comparison («Qué cambió frente a la semana anterior»): 2 o 3 ítems que dicen qué temas o qué voces aparecieron, siguieron o dejaron de aparecer frente a la semana anterior. Apóyate en las listas de tópicos del CONTEXTO ADICIONAL (los que suben, los que bajan, los que no tuvieron menciones la semana previa y los que no tuvieron esta) y cuenta el hecho que lo explica según las muestras. ${LEAD_CONVENTION} Lo normal es que el ítem NO lleve cifra: cuenta qué cambió y qué lo explica. Si una cifra sostiene lo que cuenta, cabe UN marcador {{id}} como máximo, DENTRO de una oración que diga de qué es («el tema pasó a {{topic_up_1}} menciones»); nunca suelto al final del ítem. No hables aquí de los indicadores ni de los totales: el correo los muestra en sus tarjetas.
${EDITORIAL_SHARED_BLOCKS}
${EDITORIAL_LEVEL_RULE}
Responde con la herramienta.`;

const WRITER_OVERVIEW = `

TAREA (rol REDACTOR): escribe el lede del periodo para el Overview en UNA sola pasada para que todos los bloques sean coherentes:
- headline: titular del periodo con sujeto y verbo literal, máximo 16 palabras, sin cifras ni dramatismo.
- paragraph: 3 a 5 oraciones que expliquen qué pasó en el periodo, a raíz de qué y quién lo dijo; puedes usar <strong>…</strong> en lo clave; cifras solo con marcadores {{id}}.
- highlights: 2 a 4 viñetas, cada una cuenta un hecho (no una cifra con etiqueta).
- insights: 1 o 2 ítems por sentimiento (negative, neutral, positive), con fechas del post cuando sea reacción a una publicación.
${LEVEL_AND_ISSUES_RULE}
Responde con la herramienta.`;

const WRITER_SCORECARD = `

TAREA (rol REDACTOR): escribe el resumen ejecutivo del Scorecard en UNA sola pasada para que las secciones sean coherentes:
- headline: titular del periodo con sujeto y verbo literal, máximo 16 palabras, sin cifras ni dramatismo.
- paragraph: 2 o 3 oraciones con lo central del periodo; cita el periodo tal como aparece en el contexto.
- highlights: lista vacía o 1 o 2 viñetas si algo no cabe en las secciones.
- sections.signal: qué domina la conversación (narrative de 2 a 3 oraciones, points con DOS viñetas que cuentan hechos).
- sections.emerging: qué empezó a aparecer; solo si las muestras con fecha lo demuestran; si no, de qué sigue hablando la gente, sin presentarlo como emergente.
- sections.crisis: qué críticas o hechos adversos hay y quién los dice; sin alarmismo.
Cifras solo con marcadores {{id}}. Responde con la herramienta.`;

const WRITER_LIGHT = `

TAREA (rol REDACTOR): escribe un texto breve en UNA sola pasada:
- headline: una línea con sujeto y verbo literal, máximo 16 palabras, sin cifras ni dramatismo.
- paragraph: 2 o 3 oraciones; cifras solo con marcadores {{id}}.
- highlights: 0 a 3 viñetas, cada una cuenta un hecho.
Responde con la herramienta.`;

// Tareas de QA y corrector de los correos (con `@__PURE__`: un bundle que no usa el motor las descarta).
const QA_TASK_DAILY = /* @__PURE__ */ qaTaskEditorial(false);
const QA_TASK_WEEKLY = /* @__PURE__ */ qaTaskEditorial(true);
const CORRECTOR_TASK_DAILY = /* @__PURE__ */ correctorTaskEditorial(false);
const CORRECTOR_TASK_WEEKLY = /* @__PURE__ */ correctorTaskEditorial(true);

/** El verificador piensa siempre (Opus 5.5): su tope cubre el razonamiento y la lista. */
const OPUS_TOKENS = { analyst: 5000, writer: 4000, qa: 3000, corrector: 4000, verifier: 8000 };

export const COMPOSER_PROFILES: Record<ComposerProfileId, ComposerProfile> = {
  // Correos «Primera plana»: modo editorial (bloques nuevos y prosa sin cifras).
  daily: {
    id: 'daily', subjectTag: 'Diario', scope: 'day',
    shape: { insights: true, comparison: false, editorial: true },
    stages: { analyst: true, qaAgent: true, corrector: true, verifier: true },
    includeTodaySamples: true,
    systemBase: COMPOSER_EMAIL_SYSTEM_BASE,
    analystTask: ANALYST_DAY, writerTask: WRITER_DAILY, qaTask: QA_TASK_DAILY, correctorTask: CORRECTOR_TASK_DAILY,
    maxTokens: { ...OPUS_TOKENS, analyst: 6000, writer: 5000, corrector: 5000 },
  },
  weekly: {
    id: 'weekly', subjectTag: 'Semanal', scope: 'period',
    shape: { insights: true, comparison: true, editorial: true },
    stages: { analyst: true, qaAgent: true, corrector: true, verifier: true },
    includeTodaySamples: false,
    systemBase: COMPOSER_WEEKLY_EMAIL_SYSTEM_BASE,
    analystTask: ANALYST_PERIOD_EDITORIAL, writerTask: WRITER_WEEKLY, qaTask: QA_TASK_WEEKLY, correctorTask: CORRECTOR_TASK_WEEKLY,
    // El analista del semanal fecha más hallazgos (siete días y sus días pico): con 6000 se truncaba.
    maxTokens: { ...OPUS_TOKENS, analyst: 10000, writer: 6000, corrector: 6000 },
  },
  overview: {
    id: 'overview', subjectTag: null, scope: 'period',
    shape: { insights: true, comparison: false },
    stages: { analyst: true, qaAgent: true, corrector: true },
    includeTodaySamples: false,
    systemBase: COMPOSER_WEB_SYSTEM_BASE,
    analystTask: ANALYST_PERIOD, writerTask: WRITER_OVERVIEW, qaTask: QA_TASK, correctorTask: CORRECTOR_TASK,
    maxTokens: OPUS_TOKENS,
  },
  scorecard: {
    id: 'scorecard', subjectTag: null, scope: 'period',
    shape: { insights: false, comparison: false, sections: ['signal', 'emerging', 'crisis'] },
    stages: { analyst: true, qaAgent: true, corrector: true },
    includeTodaySamples: false,
    systemBase: COMPOSER_WEB_SYSTEM_BASE,
    analystTask: ANALYST_PERIOD, writerTask: WRITER_SCORECARD, qaTask: QA_TASK, correctorTask: CORRECTOR_TASK,
    maxTokens: { ...OPUS_TOKENS, writer: 5000, corrector: 5000 },
  },
  // Perfil ligero (KPI, tópicos, texto de crisis): redactor + QA código + una vuelta de corrector.
  light: {
    id: 'light', subjectTag: null, scope: 'period',
    shape: { insights: false, comparison: false },
    stages: { analyst: false, qaAgent: false, corrector: true },
    includeTodaySamples: false,
    systemBase: COMPOSER_WEB_SYSTEM_BASE,
    analystTask: '', writerTask: WRITER_LIGHT, qaTask: QA_TASK, correctorTask: CORRECTOR_TASK,
    maxTokens: { analyst: 0, writer: 1500, qa: 1500, corrector: 1500, verifier: 0 },
  },
};

export function getProfile(p: ComposerProfileId | ComposerProfile): ComposerProfile {
  return typeof p === 'string' ? COMPOSER_PROFILES[p] : p;
}
