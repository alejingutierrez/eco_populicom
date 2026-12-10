# Spec · AI-01, una sola conexión con la IA, más nueva y más barata

Versión 0.4 · 2-dic-2026 · Spec aprobado por Alejandro el 2-dic con las recomendaciones de D1 a D6 (D5 sigue sin respuesta). P1 en el PR #197 (commit 4f648cc). P2 en el mismo PR (df0abae). P3 implementado en la rama, sin commit ni despliegue: ver secciones 8 a 10.

Fuentes del corte: fila `AI-01` de `~/Downloads/Backlog Echo.xlsx` (leída el 2-dic), tarea de Asana `1220756405764640` (sin comentarios; no se toca desde el 20-nov), `origin/main` en d49eaae, Cost Explorer y CloudWatch de la cuenta 863956448838 (sep–nov) y la configuración viva de los lambdas (2-dic). Rama de trabajo: `claude/ai-01-conexion-ia`, worktree `.claude/worktrees/ai-01-conexion`.

## 1. Qué pide el ítem

Historia: «una sola forma de hablar con los modelos más nuevos, con caché y salidas estructuradas, para que el asesor, TV y radio y el Issue Tree la reutilicen y cueste menos».

| # | Criterio de aceptación | Estado al 2-dic |
|---|---|---|
| 1 | Una sola pieza compartida que usan asesor, motor de redacción y los frentes nuevos | **No.** Hay tres conexiones y cinco llamadas escritas a mano (sección 2.1) |
| 2 | Funciona con los modelos 5.x | **A medias.** El asesor sí; `invokeClaudeWithTool` sí desde el 2-dic; `invokeClaude`, `invokeClaudeStream` y las llamadas a mano fallan con 400 |
| 3 | La caché reduce el costo de entrada en las tareas repetidas (medido) | **No.** Solo el asesor usa caché, y casi no tiene tráfico. El 99 % del gasto va sin caché |
| 4 | La conexión antigua queda retirada o marcada como legado | **No.** `bedrock.ts` es la que más se usa |

La hoja dice 60 %. Con lo medido aquí, lo hecho es el asesor (en producción desde el 2-nov) y el parche del 2-dic; lo que falta es casi todo lo que mueve el costo.

## 2. Dónde estamos

### 2.1 Quién llama a la IA y con qué

| Dónde | Tarea | Conexión | Modelo | 5.x | Caché |
|---|---|---|---|---|---|
| `eco-processor` | Clasificar cada mención (sentimiento, tópico, municipio) | A mano | Opus 4.6 → Sonnet 4.6 | No | No |
| `eco-weekly-report` | Motor de correos (analista, redactor, QA, corrector, verificador) | `composer/bedrock-llm` → `invokeClaudeWithTool` | Opus 4.6, Sonnet 4.6 (QA), Opus 5.5 (verificador) | Sí | No |
| `eco-weekly-report` | Resúmenes fuera del motor | A mano + `invokeClaudeWithTool` | Opus 4.6 → Sonnet 4.6 | Parcial | No |
| `eco-ai-tasks` | Briefings, insights, resúmenes (cada 6 h) | `invokeClaudeWithTool` ×8, `invokeClaude` ×1, motor | Opus 4.6 → Sonnet 4.6 | Parcial | No |
| `eco-metrics-calculator` | Texto del correo de crisis | A mano | Opus 4.6 → Sonnet 4.6 | No | No |
| `eco-narrative-cluster`, `-drift` | Nombrar narrativas | `invokeClaudeWithTool` | Opus 4.6 → Sonnet 4.6 | Sí | No |
| `eco-migration` | Relleno de subtópicos (manual) | A mano | Haiku 4.5 | No | No |
| Web · chat | Chat del panel | `invokeClaudeStream` | Opus 4.6 → Sonnet 4.6 | No | No |
| Web · asesor | Asesor de crisis | `advisor/llm` (`RuntimeLLM`) | Haiku, Sonnet y Opus 5.5 | Sí | Sí (1 h y 5 min) |
| Web · resumen ejecutivo, descripción de tópico, insight de métrica, reporte PDF | Textos del panel | `invokeClaudeWithTool` | Opus 4.6 → Sonnet 4.6 | Sí | No |

Los embeddings (`lib/embeddings.ts`, Nova) no son parte de este ítem.

Tres conexiones conviven: `bedrock.ts` (la antigua, tres funciones), `advisor/llm.ts` (la nueva del asesor: caché, salida estructurada, libro de tokens con costo) y `composer/bedrock-llm.ts` (un adaptador de 37 líneas sobre la antigua). Además hay cinco llamadas escritas a mano con `InvokeModelCommand`, cada una con su propio manejo de errores.

### 2.2 Cuánto cuesta (Cost Explorer, por modelo)

| Mes | Opus 4.6 | Sonnet 4.6 | Modelos 5.5 | Otros (us-east-2) | IA total | Cuenta |
|---|---|---|---|---|---|---|
| Septiembre | $543 | — | — | $716 | $1,279 | $1,683 |
| Octubre | $1,635 | $12 | $54 | $511 | $2,214 | $2,768 |
| Noviembre | $1,297 | $235 | $17 | $130 | $1,690 | $2,195 |

Lo que dicen los números de noviembre:

- **Opus 4.6: 180 millones de tokens de entrada ($990) y 11 millones de salida ($306), en 35,872 llamadas.** El 76 % del gasto es texto de entrada, y ninguno pasa por caché. La llamada promedio lleva 5,020 tokens de entrada y 310 de salida.
- **Bedrock cobra 10 % sobre el precio de lista** en los perfiles `us.*` (sale de dividir la factura): Opus 4.6 $5.50/$27.50 por millón, Sonnet 4.6 $3.30/$16.50, Opus 5.5 $4.40/$22, Sonnet 5.5 $2.20/$11, Haiku 5.5 $0.11/$0.55.
- **El gasto va por picos.** Un día normal son 3 a 5 millones de tokens y unas 700 llamadas. El 1-nov fueron 34 millones (6,299 llamadas a Opus y 8,535 a Sonnet); el 2, 4, 16, 23 y 30-nov también hubo picos. Tres días (1, 2 y 4-nov) suman un tercio del mes. Son reprocesos masivos.
- En noviembre se clasificaron 8,955 menciones. Eso explica una cuarta parte de las llamadas a Opus en días normales. **No sé qué tarea gasta el resto**: hoy ninguna llamada deja registro de cuántos tokens usó. Es lo primero que arregla este spec.
- **«Otros (us-east-2)»** son Sonnet 5 y Haiku 4.5 con caché, en otra región. Ningún lambda ni ruta de este repo llama a esos modelos ahí. No es gasto de ECHO por código; ver decisión D5.

### 2.3 Tres hallazgos que cambian el plan

1. **Pasar todo a Opus 5.5 no ahorra.** Cuesta 20 % menos por token, pero los modelos 5.x cuentan hasta 35 % más tokens por el mismo texto y siempre razonan antes de contestar (ese razonamiento se cobra como salida). Una clasificación típica cuesta $0.036 en Opus 4.6 y saldría en unos $0.043 en Opus 5.5. El ahorro está en usar un modelo más chico donde alcanza: la misma llamada sale en unos $0.022 en Sonnet 5.5 y en $0.001 en Haiku 5.5.
2. **La caché casi no sirve en Opus 4.6.** Ese modelo solo guarda prefijos de 4,096 tokens o más; los 5.x, desde 512. Y el prompt del clasificador pone la mención al principio y las reglas al final, así que no tiene prefijo repetido. Para que la caché funcione hay que reordenar el prompt (reglas primero, mención al final) y estar en un modelo 5.x.
3. **Clippings no tiene código en el repositorio.** La hoja pone como dependencia «subir a una rama el código base de Clippings». Solo existe una rama local `clippings-spec` con el spec. No hay dónde «usarla en Clippings» todavía.

## 3. Objetivo

1. Una sola pieza en `packages/shared/src/llm/` por la que pasa toda llamada a Claude del proyecto.
2. Cada llamada deja registro de tarea, modelo, tokens (nuevos, escritos en caché, leídos de caché, salida) y costo.
3. La pieza funciona igual con 4.6 y con 5.x: quien llama no sabe qué acepta cada modelo.
4. Caché activa donde hay prefijo repetido, con el ahorro medido en tokens leídos de caché.
5. Modelo por tarea elegido con medición, no por costumbre.
6. `bedrock.ts` queda como envoltura marcada de legado, sin llamadas propias a Bedrock.

Fuera del objetivo: cambiar lo que dicen los prompts, tocar los modelos del motor de correos antes de que cierre INT-02, y Clippings.

## 4. Paquetes de trabajo

### P1 · La pieza única (sin cambiar comportamiento)

`packages/shared/src/llm/`, partiendo de `advisor/llm.ts`, que ya tiene la forma correcta:

- **`models.ts`**: tabla de lo que acepta cada modelo (¿`tool_choice` forzado?, ¿`temperature`?, ¿razona siempre?, niveles de esfuerzo, mínimo de caché) y precios de Bedrock tomados de la factura. Reemplaza a `rejectsForcedToolChoice` y a `ADVISOR_PRICING` (que hoy tiene Opus 5.5 sin precio y los demás como «no verificados»).
- **`client.ts`**: `create`, `stream` y `structured<T>` (herramienta única o `output_config.format` con esquema). Arma el cuerpo según la tabla: en 4.6 conserva `temperature` y `tool_choice` forzado; en 5.x usa `auto` + herramienta estricta, esfuerzo explícito y sin `temperature`. Maneja `stop_reason` (`max_tokens`, `refusal`), reintento ante throttling y respaldo de modelo solo si quien llama lo pide.
- **`cache.ts`**: los ayudantes de prefijo del asesor, generalizados, con el chequeo de «nada variable dentro del prefijo».
- **`usage.ts`**: una línea de log estructurada por llamada (`tarea`, `modelo`, tokens, costo, milisegundos) y un filtro de métricas en CloudWatch por tarea. Es lo que permite el «medido» del criterio 3.
- Sigue sobre `bedrock-runtime` con `InvokeModel`, como hoy. La recomendación de Anthropic es el cliente Mantle del SDK, pero el estudio del asesor (oct) encontró que Mantle no servía Sonnet ni Haiku 5.5 y pide un permiso IAM que no tenemos. Queda una costura (`backend`) para cambiar después sin tocar a quien llama.
- El SDK de AWS se sigue importando en dinámico para no meterlo en el bundle de la web, y la pieza no se exporta por el barrel de `@eco/shared` (regla de tree-shaking ya conocida).

Pruebas: para cada modelo de la tabla, el cuerpo que arma la pieza; para 4.6, que tenga **el mismo contenido** que el que arma hoy `invokeClaudeWithTool` (así el motor de correos no cambia). Una prueba en vivo corta por modelo (`scripts/qa/llm-smoke.ts`, menos de $1).

### P2 · Asesor y motor sobre la pieza

- `advisor/llm.ts` y `composer/bedrock-llm.ts` pasan a ser adaptadores delgados. Mismos modelos, mismos prompts.
- `bedrock.ts`: `invokeClaude`, `invokeClaudeWithTool` e `invokeClaudeStream` se reescriben encima de la pieza y se marcan `@deprecated`. Con eso el chat y las llamadas de texto ya funcionan con 5.x sin tocar a quien llama.
- El motor de correos se vuelve a pasar por el arnés de INT-02 (`scripts/int-02-verificador-backtest.ts` y las muestras de `~/Downloads/int-02-muestra-agentes*/`) solo para confirmar que no cambió nada. **`eco-weekly-report` no se redespliega hasta después de la medición de INT-02 del 3 y 4-dic.**

### P3 · Migrar el resto de llamadas

Las cinco llamadas a mano (`eco-processor`, `eco-metrics-calculator`, `eco-weekly-report` ×1, `eco-migration`, y `scripts/`) y las rutas de la web pasan a llamar a la pieza con un nombre de tarea. Mismos modelos. En el clasificador se reordena el prompt: reglas y catálogo de la agencia primero (como `system`), la mención al final. Ese reordenamiento sí puede mover resultados, así que se compara contra una muestra antes de desplegar (ver P5).

Con P3 desplegado, una semana de registro responde la pregunta que hoy no tiene respuesta: qué tarea gasta cuánto.

### P4 · Caché donde hay prefijo repetido

| Tarea | Prefijo repetido | Requisito |
|---|---|---|
| Clasificador | Reglas + catálogo por agencia (igual en cada mención de la agencia) | Prompt reordenado (P3) y modelo 5.x (P5) |
| Motor de correos | Constitución editorial + perfil, compartidos por los cinco roles en menos de 5 min | Los roles en Opus 4.6 necesitan 4,096 tokens de prefijo; se mide si llega |
| Reporte PDF | El mismo contexto de datos en los 9 bloques | — |
| Chat | Contexto de la vista + historial | — |

Criterio: `cache_read` mayor que cero de forma sostenida en cada tarea y costo de entrada por llamada antes y después, del registro de P1.

### P5 · Modelo por tarea, con medición

Cada cambio es una variable de configuración por tarea y se revierte igual. Orden por dinero en juego:

1. **Clasificador de menciones.** Probar Haiku 5.5 y Sonnet 5.5 contra Opus 4.6 sobre una muestra de menciones ya clasificadas (unas 300 por agencia, más el set etiquetado a mano de `scripts/eval-sentiment-aaa.ts`). Se cambia solo si el acuerdo en sentimiento, pertinencia y tópico principal queda dentro del umbral que fijes (D2).
2. **Textos del panel y tareas periódicas** (resumen ejecutivo, descripción de tópico, briefings, nombres de narrativas): Sonnet 5.5 contra Opus 4.6, comparados a ciegas en 20 casos por tarea.
3. **Motor de correos**: después de que cierre INT-02, y solo con su arnés. No es parte de este ítem salvo que lo pidas.

### P6 · Legado y cierre

- `bedrock.ts` queda sin llamadas propias y marcado de legado; una regla de lint impide `InvokeModelCommand` fuera de `llm/` y de `lib/embeddings.ts`.
- Informe corto con el antes y el después por tarea (costo por llamada y porcentaje de entrada leído de caché).
- Fila de la hoja y tarea de Asana actualizadas.

## 5. Decisiones que necesito

| # | Decisión | Mi recomendación |
|---|---|---|
| D1 | ¿AI-01 se cierra con P1 a P4 y P6, más el clasificador de P5, y los modelos del motor de correos quedan para después de INT-02? | Sí |
| D2 | Umbral para cambiar el modelo del clasificador | Acuerdo de 95 % o más con Opus 4.6 en sentimiento y pertinencia, 90 % en tópico principal, y ningún retroceso en el set etiquetado a mano. Si Haiku no llega, Sonnet 5.5 |
| D3 | Clippings no tiene código en el repo. ¿Cierro AI-01 sin «usarla en Clippings» y ese criterio pasa al ítem de Clippings? | Sí. La pieza queda lista para que Clippings nazca sobre ella |
| D4 | Tope de gasto en pruebas (cada evaluación llama a Bedrock) | $100 en total; aviso antes de cada corrida de más de $20 |
| D5 | El gasto en us-east-2 (Sonnet 5 y Haiku 4.5: $716 en sep, $511 en oct, $130 en nov) no sale de este repo. ¿De quién es? | Solo necesito saberlo para no contarlo como ECHO. No lo toco |
| D6 | ¿Cambio el respaldo «Opus → Sonnet» por defecto? Hoy un fallo de Opus cae a Sonnet sin que quede registro del modelo que respondió | Mantenerlo, pero que el registro de P1 diga qué modelo contestó |

## 6. Orden

1. P1 (la pieza y sus pruebas). Un PR. No toca producción.
2. P2 en el mismo PR o el siguiente. Despliegue de la web por merge; `eco-weekly-report` espera al 5-dic.
3. P3: un lambda por vez, cada uno con su comparación de bundle vivo contra git antes de desplegar. Empieza por `eco-processor`.
4. Una semana de registro. Con eso se confirma o se corrige el orden de P4 y P5.
5. P5.1 (clasificador) y P4.
6. P6.

Commit, push, cada despliegue de lambda y cada merge a `main` se piden por separado.

Estimación de ahorro, con lo que hoy se puede afirmar: el clasificador en estado normal son unas 9,000 llamadas al mes a $0.036 (unos $320); en Haiku 5.5 serían menos de $15, en Sonnet 5.5 unos $200. Los reprocesos masivos pesan más que eso y usan el mismo camino. El resto depende del reparto por tarea, que se conoce después del paso 4.

## 7. Lo que queda fuera y sigue después

- **Reprocesos masivos por lotes.** El procesamiento por lotes cuesta la mitad. No verifiqué qué modelos lo aceptan en Bedrock. Va después de saber cuánto pesan los reprocesos.
- **Clippings e Issue Tree**: nacen sobre la pieza; no se construyen aquí.
- **Cliente Mantle del SDK de Anthropic**: cuando sirva todos los modelos 5.5 y se abra el permiso IAM.
- **Cron duplicado**: `eco-processor-reprocess-unclassified-manual` y el `ProcessorReprocessUnclassifiedDaily` de CDK están los dos activos a las 08:30 UTC. `CLAUDE.md` dice borrar el manual cuando existiera el de CDK. No lo toqué.
- `eco-migration` tiene acciones que solo existen en el bundle vivo: su llamada a Haiku 4.5 se migra editando el bundle, no desde `index.ts`.

## 8. Estado de la implementación (2-dic)

### Hecho: P1, la pieza única

Sin commit, sin push, sin despliegue. No cambia nada en producción: ningún lambda ni ruta la usa todavía.

- `packages/shared/src/llm/`: `models.ts` (qué acepta cada modelo y precios de la factura), `client.ts` (`create`, `stream`, `streamEvents`, `structured`, respaldo de modelo explícito), `usage.ts` (registro por llamada, costo, tope de gasto por corrida) y `cache.ts` (puntos de corte y chequeo de prefijo estable). Se importa por ruta (`@eco/shared/src/llm`); no entra al barrel.
- Pruebas: `apps/web/src/lib/llm/llm.test.ts`, 41 casos. Comparan el cuerpo que arma la pieza con el que arma hoy `invokeClaudeWithTool` (Opus 4.6, Sonnet 4.6, Haiku 4.5, Opus 5.5, Sonnet 5.5) y con el del asesor (`buildRuntimeBody`): son iguales. La suite completa de la web queda como en `main`: 49 suites en verde y las 4 del asesor que ya fallaban por archivos generados que no están en el repo.
- Humo contra Bedrock real (`scripts/qa/llm-smoke.ts`): 6 modelos, 27 llamadas, $0.12, 0 fallas. Comprueba la tabla contra el servicio, la respuesta por herramienta, el streaming, la salida estructurada y la caché.

### Lo que confirmó el humo

| Modelo | `tool_choice` forzado | `temperature` | Caché con un prefijo de ~9,000 caracteres |
|---|---|---|---|
| Opus 4.6 | Sí | Sí | No guarda (2,659 tokens, mínimo 4,096) |
| Sonnet 4.6 | Sí | Sí | Sí |
| Haiku 4.5 | Sí | Sí | No guarda (mínimo 4,096) |
| Opus 5.5 | 400 | 400 | Sí |
| Sonnet 5.5 | 400 | 400 | Sí |
| Haiku 5.5 | Sí | 400 | Sí |

- **El mismo texto son 2,659 tokens en los 4.6 y 3,692 en los 5.5: 39 % más.** Es más de lo que dice la guía (hasta 35 %) y pesa en cualquier cuenta de ahorro: Opus 5.5 es 20 % más barato por token pero sale más caro por llamada.
- Haiku 5.5 sí acepta `tool_choice` forzado; solo rechaza `temperature`.

### Lo que cambió respecto al diseño

- No añadí reintentos propios ante throttling: el SDK de AWS ya reintenta tres veces. La pieza solo maneja el respaldo de modelo, y solo si quien llama lo pide.
- El filtro de métricas por tarea en CloudWatch va con P3, cuando los lambdas empiecen a emitir el registro. Mientras, se consulta con Logs Insights.
- La escritura de caché sin desglose se cuenta a 5 minutos (el valor por defecto de la API); el asesor la contaba a 1 hora. Se alinea al pasar el asesor a la pieza (P2).

### Falta

- Visto bueno para commit, push y PR de P1.
- P2 a P6, en el orden de la sección 6.

## 9. Estado de P2 (2-dic)

### Hecho

Sin commit ni despliegue. Mismos modelos y mismos prompts en todas partes.

- **`bedrock.ts` ya no llama a Bedrock.** `invokeClaude`, `invokeClaudeWithTool` e `invokeClaudeStream` conservan su firma y delegan en la pieza; quedan marcadas como legado. Aceptan un `task` opcional para el registro; sin él, la llamada se registra como `legacy.tool.<herramienta>`, `legacy.text` o `legacy.stream`.
- **Las tres funcionan ahora con los 5.x.** Antes, el chat (`invokeClaudeStream`) y `invokeClaude` devolvían 400 con Opus 5.5 y Sonnet 5.5 por la `temperature`, y `invokeClaude` leía solo el primer bloque de la respuesta, que en los 5.x es el razonamiento.
- **Motor de correos**: `composer/bedrock-llm.ts` pasa la tarea por rol (`composer.analyst`, `composer.writer`, `composer.qa`, `composer.corrector`, `composer.verifier`). Sigue sin respaldo de modelo.
- **Asesor**: `RuntimeLLM` es un adaptador sobre la pieza. Sus precios y su libro de tokens no se tocaron (ver «Falta»).
- Todo lo que hoy pasa por estas funciones empieza a dejar una línea de registro por llamada con tokens y costo en cuanto se despliegue, sin tocar a quien llama.

### Cómo se comprobó

- Pruebas: 57 casos. Los cuerpos que enviaba `invokeClaudeWithTool` antes de AI-01 están escritos a mano en la prueba como referencia fija, para 4.6 y para 5.5; la envoltura y la pieza producen exactamente esos cuerpos. El asesor se compara contra `buildRuntimeBody`.
- En vivo contra Bedrock, las tres envolturas con Opus 4.6, Opus 5.5 y Sonnet 5.5, y el asesor con Haiku 5.5: todas respondieron.
- Bundles con esbuild: `eco-alerts`, que no llama a la IA, no arrastra la pieza; `eco-weekly-report`, `eco-ai-tasks` y `eco-narrative-cluster` sí la llevan.
- No corrí el arnés de INT-02 contra las muestras: el cuerpo que recibe Bedrock es el mismo, así que el resultado del motor no puede cambiar por este paquete. Se corre antes de redesplegar `eco-weekly-report` (después del 4-dic).

### Encontrado de paso (no es de este ítem)

- **El despliegue de la web de `main` está fallando desde el PR #196** (corrida del 2-dic 16:41Z en d49eaae: «Deploy ECO Web to ECS», fallida). Producción sigue en 23937dc. La causa probable es un error de tipos: `apps/web/src/app/api/ai/metric-insight/composer.ts` línea 53 no declara `verifier` en `maxTokens`, y el rol se añadió en #196. Mientras no se arregle, ningún merge despliega la web, tampoco los de AI-01. No lo toqué.

### Falta

- Visto bueno para commit y push de P2 al PR #197.
- Pasar los precios y el libro de tokens del asesor a los de la pieza. Hoy el asesor no le pone costo a Opus 5.5; con los precios nuevos sí lo tendría y su freno de «3 veces lo esperado» podría empezar a dispararse. Va aparte, con sus cifras esperadas revisadas.
- P3 a P6.

## 10. Estado de P3 (2-dic)

### Hecho

Sin commit ni despliegue. Mismos modelos y **mismos prompts**.

- **`eco-processor`** (clasificador): la llamada a mano pasa por la pieza con la tarea `processor.classify`. El cuerpo que recibe Bedrock es idéntico al de antes y queda fijado en una prueba. El enfriamiento ante throttling y el paso al modelo de respaldo siguen en el lambda, sin cambios.
- **`eco-metrics-calculator`** (texto del correo de crisis): tarea `metrics-calculator.crisis-editorial`.
- **`eco-weekly-report`** (resúmenes fuera del motor): tarea `weekly-report.<herramienta>`.
- **Chat de la web**: tarea `web.chat`. El resto de rutas y `eco-ai-tasks` ya pasaban por `bedrock.ts`; se registran por el nombre de su herramienta (`legacy.tool.<herramienta>`).
- Ya no queda ningún `InvokeModelCommand` para Claude fuera de la pieza en lambdas ni en la web. Quedan `lib/embeddings.ts` (Nova, fuera del ítem), `eco-migration` (ver abajo) y dos scripts de evaluación.

### Lo que cambió respecto al diseño

- **El prompt del clasificador no se reordenó en este paquete.** El clasificador tiene versiones de prompt selladas en cada mención (`nlp_prompt_version`) y una prueba que exige que el prompt de siempre no cambie ni un carácter. Reordenarlo es una versión nueva de prompt y mueve resultados, igual que cambiar de modelo. Las dos cosas se evalúan juntas, con una sola muestra, en P5. Así P3 se puede desplegar sin riesgo para los datos.
- Un cambio menor de comportamiento: en el correo de crisis y en los resúmenes de `eco-weekly-report`, una respuesta cortada por `max_tokens` ahora pasa al modelo de respaldo. Antes, el correo de crisis aceptaba la respuesta cortada tal como viniera.
- `eco-migration` no se tocó: su llamada a Haiku 4.5 vive en acciones que solo existen en el bundle desplegado. Se usa a mano y casi nunca; queda fuera salvo que lo pidas.

### Bundles vivos contra git (antes de redesplegar)

Comparé las fuentes de los bundles desplegados (traen sourcemap) con `main`:

| Lambda | Desplegado | Resultado |
|---|---|---|
| `eco-processor` | 30-nov | 30 fuentes propias, todas están en el historial de `main`. Sin código huérfano |
| `eco-metrics-calculator` | 24-nov | 35 fuentes propias, todas en el historial de `main`. Sin código huérfano |

Los dos están más viejos que `main`, así que **redesplegarlos trae también cambios ya mergeados que aún no llevan**:

- Los dos: `composer/interpretation.ts`, `prompts.ts` y `profiles.ts` de INT-02 (#195 y #196).
- `eco-metrics-calculator`: además `topics.ts` de DAT-03 (#193, el tópico del Secretario del DDEC), que hoy no tiene.

`eco-weekly-report` no se redespliega hasta después de la medición de INT-02 (4-dic); `eco-ai-tasks` y `eco-narrative-cluster` se comparan cuando les toque.

### Falta

- Visto bueno para commit y push de P3.
- Despliegue, un lambda por vez y con visto bueno en cada uno: primero `eco-processor`.
- Filtro de métricas por tarea en CloudWatch (CDK), cuando los lambdas ya emitan.
- P4 a P6.

### Despliegue de `eco-processor` (2-dic 17:18Z)

- Desplegado desde e69d453 con esbuild (minificado, con sourcemap, como lo hace CDK). Contra el bundle anterior solo añade las tres fuentes de la pieza y dos archivos del motor de correos que el processor no usa (entran por el barrel).
- Primeras 3 menciones tras el despliegue: clasificadas y guardadas, 0 fallos. Cada una dejó su línea de registro: unos 4,100 tokens de entrada y 280 de salida, **$0.03 por mención** en Opus 4.6, sin caché.
- Vuelta atrás: el zip anterior (30-nov, sha `voTNNk…`) está en la carpeta de notas de la sesión como `eco-processor-vivo-2026-11-30-voTNNk.zip`; se revierte con `aws lambda update-function-code`.
- Consulta del gasto por tarea (Logs Insights, grupo `/aws/lambda/eco-processor`): `filter ispresent(llm_usage.task) | stats count(), sum(llm_usage.costUsd), sum(llm_usage.usage.inputNew) by llm_usage.task, llm_usage.model`.

### Despliegue de `eco-metrics-calculator` (2-dic 17:21Z)

- Desplegado desde e69d453, mismo empaquetado. Contra el bundle anterior añade las tres fuentes de la pieza y los dos archivos del motor que no usa; además lleva ya `topics.ts` de DAT-03 (#193).
- Probado con la vista previa del correo de crisis de DDEC (`previewCrisis`, no envía ni escribe): devolvió el correo completo y dejó su línea de registro: 5,591 tokens de entrada y 1,112 de salida, **$0.06 por correo de crisis** en Opus 4.6.
- Dos corridas (la vista previa y una programada) sin errores.
- Vuelta atrás: `eco-metrics-calculator-vivo-2026-11-24-EL-oxQ.zip` en la carpeta de notas de la sesión.

## 11. P5.1 · Evaluación del clasificador (2-dic)

Arnés: `scripts/ai-01-clasificador-eval.ts`. Muestra: 287 menciones de los últimos 21 días (DDEC 101, DF 85, Gobernadora 101); 201 al azar y 86 de refuerzo con negativos y positivos. Costo de la corrida: $15.69. Datos en `~/Downloads/ai-01-clasificador-eval/` (fuera del repo).

Producción clasifica todo con la rúbrica antigua («legacy»); la v2 no está activa en ninguna agencia. Se evaluó contra la antigua.

| Brazo | Sentimiento | Pertinencia | Tópico principal | Costo por mención | Entrada leída de caché |
|---|---|---|---|---|---|
| Opus 4.6 contra sí mismo (piso de ruido, n=60) | 100 % | 98.3 % | 95.0 % | $0.0347 | 0 % |
| Haiku 5.5, prompt de producción | 81.9 % | 69.0 % | 80.5 % | $0.0009 | 0 % |
| Haiku 5.5, prompt en dos partes | 81.5 % | 71.8 % | 79.4 % | $0.0004 | 82.8 % |
| Sonnet 5.5, prompt en dos partes | 85.0 % | 75.6 % | 87.1 % | $0.0066 | 83.8 % |

Solo en las 201 al azar (la mezcla real): Haiku 88.1 % y 87.1 % en sentimiento; Sonnet 92.0 %.

- **Ninguno llega al umbral de D2** (95 % en sentimiento y pertinencia, 90 % en tópico). No se cambia el modelo del clasificador con esta evidencia.
- **La caché funciona**: con el prompt en dos partes, el 83 % de la entrada se lee de caché.
- **El prompt en dos partes no mueve los resultados** de forma medible (Haiku: 81.9 % contra 81.5 %).
- **Los desacuerdos van casi todos hacia «neutral»**: los modelos nuevos pasan a neutral menciones que Opus 4.6 marca negativas (17 a 20) o positivas (17 a 18).
- **Contra personas, la referencia tampoco es la verdad**: en el set de AAA etiquetado a mano (37 casos difíciles), Opus 4.6 acierta 24, Haiku 5.5 24 y Sonnet 5.5 26. «Acuerdo con Opus» mide parecido, no acierto.
- Opus 4.6 hoy coincide en 98.3 % con lo que hay guardado en producción: el arnés reproduce bien al processor.

### Brazo adicional: Opus 5.5 con el prompt en dos partes (esfuerzo bajo)

| Brazo | Sentimiento | Pertinencia | Tópico principal | Costo por mención | Leído de caché |
|---|---|---|---|---|---|
| Opus 5.5, prompt en dos partes | 88.5 % | 79.4 % | 82.2 % | $0.0135 | 83.8 % |

En las 201 al azar: sentimiento 93.5 %, pertinencia 82.1 %, tópico 83.1 %. En el set etiquetado a mano: 26 de 37. Costo de esta corrida: $4.38.

**Tampoco llega al umbral.** Costaría 61 % menos por mención que Opus 4.6, pero cambia la pertinencia en una de cada cinco menciones y el tópico principal en una de cada seis.

### Conclusión de P5.1

- El clasificador se queda en Opus 4.6. Ningún modelo probado reproduce sus etiquetas dentro del umbral de D2.
- El desacuerdo más grande es en **pertinencia** (69 % a 79 % de acuerdo, en los cuatro candidatos), y la pertinencia decide qué menciones entran a los indicadores. Cambiar de modelo movería las cifras del panel.
- Contra personas, los cuatro modelos aciertan parecido (24 a 26 de 37). Con el umbral actual («parecerse a Opus 4.6») ningún modelo más barato puede pasar; para decidir por acierto haría falta un set etiquetado a mano de las tres agencias activas (el que hay es de AAA, en pausa, y solo de sentimiento).
- El prompt en dos partes queda en la librería, sin usar en producción: en Opus 4.6 el prefijo no llega al mínimo de 4,096 tokens que ese modelo cachea.
- Gasto total en pruebas de AI-01 al 2-dic: unos $22 de los $100 de tope.
