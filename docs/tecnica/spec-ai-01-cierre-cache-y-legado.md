# AI-01 (cierre) · Caché medida y retiro de la conexión antigua

Estado: spec para implementar · Fecha: 13-dic-2026 · Vence: 18-dic-2026 · Esfuerzo: 12 a 14 h
Responsable: Alejandro · Avance previo: 80 %
Complementa a `spec-ai-01-conexion-unica-ia.md` y **corrige su tabla P4** (ver sección 2).

## 1. Qué falta para cerrar AI-01

De los cuatro criterios de la tarea quedan dos:
- «La caché reduce el costo de entrada en las tareas repetidas (medido).» Hoy solo el asesor de crisis usa caché.
- «La conexión antigua queda retirada o marcada como legado.» Está marcada, pero todavía la importan nueve sitios y la mayoría de sus llamadas se registran sin nombre de tarea.

## 2. Lo que encontramos y cambia el plan

1. **Casi todo corre en Opus 4.6, que solo guarda en caché prefijos de 4,096 tokens o más.** Por debajo, Bedrock acepta la marca y no guarda nada, sin avisar (`llm/cache.ts:59-62`, `llm/models.ts:24, 34-49`). Sonnet 4.6 guarda desde 1,024 y la familia 5.5 desde 512.
2. **El orden del prefijo es herramientas → system → mensajes, y debe coincidir byte por byte.** Cada rol del motor de redacción usa una herramienta distinta, así que **no hay prefijo compartido entre roles**, que es lo que suponía la tabla P4 del spec anterior. Lo que sí se repite: el mismo rol entre agencias y los reintentos (hasta 3 llamadas idénticas, `composer/call.ts:60`).
3. **La clasificación de menciones pone la mención primero**, así que hoy no repite nada. Existe una versión en dos partes (`buildClassificationPromptParts`, `infra/lambda/lib/classification-rubric.ts:375`) que dio 83 % de lecturas de caché en la evaluación, pero su prefijo queda por debajo de 4,096 tokens en Opus 4.6.
4. **El uso no se guarda en ninguna tabla**: solo queda en los logs (`llm_usage`, `llm/usage.ts:89`). No hay filtro de métricas en CloudWatch.
5. Los modelos 5.x cuentan cerca de 39 % más tokens por el mismo texto: el ahorro hay que medirlo en dólares, no en tokens.

## 3. Dónde vale la pena (ordenado por beneficio esperado)

| # | Tarea | Frecuencia | Qué se repite | Qué hay que hacer | ¿Entra? |
|---|---|---|---|---|---|
| 1 | Clasificación (`processor.classify`) | Cada mención, ~9 mil al mes, $0.03 c/u | Reglas y catálogo de la agencia | Prompt en dos partes + llegar al mínimo de 4,096 | **Sí, con medición previa** |
| 2 | Motor de redacción (5 roles) | Diario y Semanal por agencia, más la web | Constitución + reglas del equipo por rol | Marca de caché en `system` por rol; sirve entre agencias y en reintentos | **Sí** |
| 3 | Chat | Por mensaje | Prompt del chat (~11.6 KB) + historial | Permitir `cache_control` en `invokeClaudeStream` y marcar el último turno | **Sí** |
| 4 | Informe PDF (9 llamadas) | Por exportación | Contexto compartido al inicio de las 9 | Hoy salen en paralelo con 9 herramientas distintas: exige una llamada previa y unificar herramientas | No (costo alto, uso bajo) |
| 5 | Briefings, descripciones, crisis, narrativas | Bajo | System constante, corto | — | No |

## 4. Diseño

### 4.1 Medición primero (base)
Antes de tocar nada:
- Consulta de Logs Insights guardada (la de `llm/usage.ts:87`) ampliada con `cacheRead`, `cacheWrite5m` y `costUsd` por `task` y `model`.
- Línea base de 7 días por tarea: llamadas, tokens de entrada nuevos, costo.
- Filtro de métricas de CloudWatch sobre `llm_usage` (costo y proporción de lecturas de caché por tarea) en el stack de monitoreo, para que la medición no dependa de correr una consulta a mano.

Indicador de éxito: `cacheReadShare` (`usage.ts:62`) y costo de entrada por llamada, antes y después, misma tarea y mismo modelo.

### 4.2 Nombres de tarea (requisito para medir)
Todas las llamadas que hoy se registran como `legacy.tool.<herramienta>` reciben un `task`
propio (`ai-tasks.briefing`, `ai-tasks.topic-description`, `web.export-report.<bloque>`,
`web.executive-summary`, `narratives.naming`, etc.).

### 4.3 Clasificación
1. Medir con `approxTokens` y con una llamada real el tamaño del prefijo de `buildClassificationPromptParts` por agencia.
2. Si pasa de 4,096 en Opus 4.6: activar el prompt en dos partes con marca de 5 minutos en el prefijo.
3. Si no llega: **no rellenar el prompt para alcanzar el mínimo**. Se deja documentado y la clasificación queda sin caché hasta que cambie de modelo.
4. Activarlo cambia `nlp_prompt_version` (sufijo `+split`). Antes de producción, correr la evaluación existente (`scripts/ai-01-clasificador-eval.ts`, 287 menciones) y exigir que la clasificación coincida con la actual en pertinencia y sentimiento en al menos 98 %. El texto es el mismo, solo cambia el orden; si coincide menos, no se activa.
5. Activación por agencia con variable de entorno, empezando por DDEC, 48 horas.

Nota: la ingesta llega en ráfagas; una caché de 5 minutos solo rinde si hay varias menciones de la misma agencia en esa ventana. La línea base de 4.1 debe incluir cuántas llamadas caen a menos de 5 minutos de la anterior de su agencia.

### 4.4 Motor de redacción
- `system` pasa a bloques: constitución y reglas del equipo con marca de caché (1 hora), sufijo del rol después. Mismo patrón que el asesor (`advisor/cache.ts:24-64`).
- No se unifican las herramientas entre roles (cambiaría el comportamiento de los correos por un ahorro incierto).
- El revisor final (Opus 5.5, mínimo 512) es donde la marca seguro rinde; analista, redactor y corrector (Opus 4.6) solo si su `system` pasa de 4,096. Se mide por rol.
- `assertStablePrefix` en las pruebas: ningún prefijo marcado lleva fechas ni identificadores.
- No cambia el texto que recibe el modelo, así que `COMPOSER_VERSION` no sube.

### 4.5 Chat
`invokeClaudeStream` acepta `system` en bloques y `withTurnBreakpoint` en el último turno. Corre en Sonnet 4.6 como respaldo (mínimo 1,024) y Opus 4.6 como principal: medir en cuál rinde.

### 4.6 Retiro de la conexión antigua
- Migrar a `createLlm` los nueve importadores de `packages/shared/src/bedrock.ts`: `composer/bedrock-llm.ts`, `ai-tasks` (6 llamadas), `narrative-cluster/naming.ts`, y las rutas web `eco-topic-description`, `eco-executive-summary`, `ai/metric-insight`, `export/report`, `chat/stream`; más `scripts/live-export-report.ts`.
- Borrar `bedrock.ts` cuando no quede ningún importador.
- Prueba estática en `data-contract.test.ts`: nadie fuera de `packages/shared/src/llm` importa `InvokeModelCommand` para modelos Claude ni el archivo retirado. Excepciones nombradas: embeddings (`infra/lambda/lib/embeddings.ts`) y la acción manual de `eco-migration`.
- Renombrar el `invokeClaudeWithTool` local de `weekly-report/index.ts:2508` para que no se confunda con el retirado.

Fuera de alcance: pasar el asesor a la tabla de precios y al contador compartidos (tiene copias propias); queda como tarea aparte.

## 5. Criterios de aceptación

1. Informe publicado con costo de entrada por llamada y proporción de lecturas de caché, antes y después, para clasificación, cada rol del motor y chat, con 7 días de datos de producción después del cambio.
2. Donde el prefijo no alcanza el mínimo del modelo, queda escrito y no se cuenta como ahorro.
3. La clasificación con el prompt en dos partes coincide ≥ 98 % con la actual en la evaluación de 287 menciones, o no se activa.
4. Ninguna llamada de producción se registra como `legacy.tool.*`.
5. `packages/shared/src/bedrock.ts` no existe y la prueba estática lo vigila.
6. Los correos Diario y Semanal de las tres agencias se generan en modo de prueba sin cambios de texto atribuibles al cambio.

La fecha del 18-dic cubre el código y el despliegue. El criterio 1 pide 7 días de datos: **el cierre real de AI-01 es el 28-dic**.

## 6. Plan de trabajo

| Paso | Horas |
|---|---|
| Línea base, consulta guardada y filtro de métricas | 2 |
| Nombres de tarea en todas las llamadas | 1.5 |
| Motor de redacción: `system` en bloques y pruebas | 2.5 |
| Chat: caché en el último turno | 1.5 |
| Clasificación: medir prefijo, evaluación de 287, activación por agencia | 3 |
| Migrar importadores, borrar `bedrock.ts`, prueba estática | 2.5 |
| Informe de ahorro (a los 7 días) | 1 |

## 7. Riesgos

- **Ahorro menor al esperado.** Es posible que en Opus 4.6 casi nada alcance el mínimo y el ahorro real quede en el revisor final y el chat. El spec lo acepta: el criterio es medir y decir la verdad, no forzar un número.
- **Escribir en caché cuesta más** (1.25× a 5 minutos, 2× a 1 hora): una marca que nunca se lee encarece. Por eso cada marca se valida con datos y se quita si su proporción de lecturas es baja.
- **Clasificación:** cualquier cambio en el orden del prompt puede mover la pertinencia; la evaluación del punto 4.3 es la barrera.
- Se tocan cinco despliegues (`eco-processor`, `eco-weekly-report`, `eco-ai-tasks`, `eco-narrative-cluster`, web): comparar cada bundle vivo contra la rama antes de subir. `eco-processor` tiene una variable puesta a mano (`RUBRIC_V2_SHADOW_AGENCIES`) que un `cdk deploy` borraría: desplegar solo código.

## 8. Preguntas abiertas

1. Si la clasificación no alcanza el mínimo en Opus 4.6, ¿la dejamos sin caché (recomendado) o abrimos una evaluación para pasarla a un modelo con mínimo menor? La prueba del 10-dic con modelos más baratos no dio la calidad necesaria.
2. ¿Aceptas que AI-01 se cierre el 28-dic, cuando haya 7 días de medición, y no el 18?

### Decisiones (13-dic-2026)

- Si la clasificación no llega al mínimo de caché, se queda sin caché (no se infla el prompt).
- Cierra el 28-dic-2026, con medición de 7 días.

## 9. Medición del 13-dic-2026 y lo que se activó

Línea base, 7 días antes del cambio (Logs Insights sobre `llm_usage`): $172 en total. Clasificación $126 (4,142 llamadas, ~4,460 tokens de entrada c/u), motor de redacción $37, llamadas sin nombre $9. Cero lecturas de caché.

Prefijos medidos con dos llamadas reales idénticas (`scripts/ai-01-medir-prefijos.ts`):

| Prefijo | Modelo | Tokens del prefijo | ¿Bedrock lo guarda? |
|---|---|---|---|
| Clasificación DDEC (legacy / v2) | Opus 4.6 | 4,534 / 4,934 | Sí |
| Clasificación DF (legacy / v2) | Opus 4.6 | ~3,650 / ~3,900 | No |
| Clasificación Gobernadora (legacy / v2) | Opus 4.6 | ~3,500 / ~3,800 | No |
| Motor, correos (constitución + reglas) | Opus 4.6 | 4,276 | Sí |
| Motor, correos | Opus 5.5 | 5,611 | Sí |
| Motor, web | Opus 4.6 | ~3,560 | No |
| Chat (solo system) | Opus 4.6 / Sonnet 4.6 | ~1,090 | No / Sí |

Decisiones con estos datos:

- **Motor de redacción: activado.** `system` con marca de 1 hora en todos los roles (`composer/bedrock-llm.ts`). Rinde en los correos; en la web la marca no hace nada ni cuesta. La caché de 1 hora está comprobada en Opus 4.6 y 5.5.
- **Clasificación: no se activa.** Gobernadora, que es el grueso del volumen, y DF no alcanzan el mínimo; por la decisión del 13-dic no se rellena el prompt. DDEC sí alcanza, pero son pocas menciones por semana y activarlo exige cambiar el orden del prompt y revalidar la clasificación: no compensa.
- **Chat: no se activa.** No hubo ninguna llamada de chat en los 7 días medidos y su `system` no alcanza el mínimo en el modelo principal.
- **Ahorro esperado: pequeño** (del orden de $1 a $2 por semana, sobre los $37 del motor). El costo está en la clasificación, y ahí la palanca no es la caché: DDEC y DF clasifican cada mención dos veces (la segunda es la sombra de la rúbrica v2, `RUBRIC_V2_SHADOW_AGENCIES`). Decidir si la sombra sigue es lo que más mueve el costo.
- El filtro de métricas en CloudWatch no se creó (pide desplegar el stack de monitoreo); queda la consulta guardada «ECO · uso de IA por tarea» en Logs Insights.
