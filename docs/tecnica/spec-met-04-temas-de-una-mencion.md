# MET-04 · Contar todos los temas de una mención

Estado: spec para implementar · Fecha: 13-dic-2026 · Vence: 18-dic-2026 · Esfuerzo: 10 a 12 h
Responsable: Alejandro · Avance previo: 45 % · Depende de: una decisión (sección 4.1)

## 1. Problema

Una mención puede tocar varios temas. Casi todo ECO la cuenta solo en su tema principal, así
que un tema que suele aparecer como secundario se ve chico: en DDEC, 30 días, «Gestión del
Secretario» tiene 77 menciones como principal y 326 contando secundarias. La pantalla de
Tópicos ya muestra las dos cifras, pero el resto del producto no, y además cada superficie
filtra las menciones de forma distinta, de modo que la misma pregunta puede dar cifras diferentes.

## 2. Cómo está hoy (verificado en código)

**Modelo.** `mention_topics(mention_id, topic_id, subtopic_id, confidence)`, llave `(mention_id, topic_id)`.
No hay columna de «principal»: cada consulta lo calcula como la fila de mayor confianza,
desempate por `topic_id` menor.

**Dos cosas varían entre superficies:** qué filas cuentan (principal o todas) y qué menciones entran.
Los filtros en uso son cuatro: H (no duplicada y pertinencia distinta de «baja»), *bandera*
(`universeFilterSql`, que se vuelve estricto para agencias marcadas), S (siempre estricto) y D (solo no duplicada).

| Superficie | Cuenta | Filtro |
|---|---|---|
| Tópicos y Overview (`sentiment-report.ts:349-413`, `eco-data/route.ts:606-643`) | principal, con secundarias como dato extra | bandera |
| PDF (`api/export/report/route.ts:254`) | principal + columna «Secund.» | **H siempre** |
| Correos Diario y Semanal (`weekly-report/index.ts:604, 833, 1281, 1828`) | principal | **H siempre** |
| Movimientos de tópicos del Semanal (`index.ts:1224`) | principal | **D, sin pertinencia** |
| Descripción del tópico A (`ai-tasks/index.ts:1656-1690` → `topics.description`) | **todas** | D |
| Descripción del tópico B (`api/eco-topic-description/route.ts:455-471`) | principal | H fijo |
| Briefings (`ai-tasks/index.ts:494, 637, 707`) | **todas** | D |
| Alerta de crisis, tópicos principales (`metrics-calculator/index.ts:1413`) | **todas** | H |
| Lista de menciones (`lib/mentions/query.ts:480-503`) | `topicMode=primary` o todas (por defecto) | bandera |
| Geografía y términos | todas | bandera |

**Los «dos orígenes de los resúmenes».** La pantalla de Tópicos muestra dos descripciones de un
mismo tópico que salen de caminos distintos: A (texto único de 30 días, cuenta todas las filas,
filtro D; panel lateral) y B (por periodo, solo principal, filtro H; detalle del tópico). El
comentario del propio endpoint B registra el síntoma: 612 menciones en el texto contra 183 en pantalla.

**Defectos encontrados de paso.**
- Un tópico que solo aparece como secundario **no se lista nunca** (las secundarias se cuelgan de las filas principales: `eco-data:641`, `sentiment-report.ts:411`).
- La fila «Otros tópicos» suma secundarias y puede contar una mención dos veces.
- Cinco consultas eligen el nombre del tópico principal sin el desempate (`composer-data.ts:101`, `weekly-report/index.ts:2341`, `ai-tasks/aggregates.ts:211`, `ai-tasks/index.ts:535`, `eco-executive-summary/route.ts:554`); en un empate pueden nombrar otro tópico que la pantalla.
- El filtro por subtópico de la lista de menciones toma cualquier fila aunque el modo sea «principal».

**Pruebas existentes.** `data-contract.test.ts`, `universe-routes.test.ts` y `scripts/contract-check-live.ts`
(G1: los principales suman el total; G6: principal ≤ todas). Ninguna compara la cifra de un tópico entre superficies.

## 3. Alcance

Entra: una sola definición de las dos cifras, un solo filtro por agencia en todas las
superficies, un solo origen para la descripción del tópico y la prueba que lo vigila.

No entra: cambiar la clasificación ni el modelo de datos; el subtópico «Contenido Institucional
y Reacciones» de DDEC (es reclasificación, va por DAT-03).

## 4. Diseño

### 4.1 Regla de producto (decisión pendiente, con recomendación)
Dos cifras con nombre fijo en todo el producto:

- **Menciones del tema** = es su tema principal. Suma el total; es la base de todos los porcentajes.
- **Aparece en** = principal o secundario. No suma el total y **nunca lleva porcentaje**.

Recomendación para correos y Overview: el ranking y los porcentajes siguen por tema principal
(para que sumen 100 % y no se muevan las cifras que el cliente ya conoce) y se añade «aparece en N»
como dato secundario junto al tópico. Alternativa: ordenar por «Aparece en»; cambia qué tópico
sale primero en los correos y rompe la comparación con semanas anteriores.

### 4.2 Un solo lugar para contar
Función compartida en `packages/shared/src/aggregations/`, `loadTopicCounts(client, agencyId, range, uopts)`,
que devuelve por tópico `{ primary, appearsIn }` con el desempate canónico y `universeFilterSql(uopts)`.
Lista también los tópicos que solo aparecen como secundarios (con `primary = 0`).
«Otros tópicos» se calcula sobre menciones distintas.

La usan: `loadTopicsTable`, `eco-data` TOPICS, el PDF, los correos, los movimientos del Semanal,
`topic-descriptions`, briefings y la alerta de crisis.

### 4.3 Un solo filtro
Correos, PDF, `eco-topic-description`, `metric-insight` y las tareas de `ai-tasks` pasan a recibir
las opciones de universo de la agencia en vez de H o D fijos. Para las agencias sin bandera
estricta H no cambia nada; D → bandera sí baja las cifras de los movimientos del Semanal, las
descripciones y los briefings (dejan de contar pertinencia «baja»).

### 4.4 Un solo origen para la descripción
Queda el camino B (por periodo, con caché). El panel lateral deja de leer `topics.description`
y pide B para el periodo en pantalla. La acción `topic-descriptions` de `ai-tasks` se conserva
solo para precalentar la caché de B a 30 días, con los mismos conteos de 4.2. Las cifras que el
texto cite salen de `loadTopicCounts`.

### 4.5 Correcciones menores
Desempate en las cinco consultas de nombre; el filtro por subtópico respeta `topicMode`.

## 5. Pruebas

- **Estática** (`data-contract.test.ts`): ningún archivo fuera de la función compartida cuenta filas de `mention_topics` por tópico; lista explícita de excepciones (geografía, términos, lista de menciones).
- **En vivo** (`contract-check-live.ts`, G7 nuevo): para cada agencia y 7/30 días, la cifra `primary` y `appearsIn` de los 5 tópicos mayores es idéntica en: tabla compartida, `eco-data` TOPICS, datos del correo Diario y cabecera de la descripción. El script deja de tener H fijo y usa la bandera de la agencia.
- **Unitarias** de `loadTopicCounts`: empate de confianza, tópico solo secundario, mención duplicada, pertinencia baja.

## 6. Criterios de aceptación

1. «Menciones del tema» y «Aparece en» dan el mismo número en Tópicos, Overview, PDF, correos y descripción, para el mismo periodo y agencia (G7 en verde para las tres agencias).
2. Ningún porcentaje usa «Aparece en» como numerador.
3. Un tópico que solo aparece como secundario se ve en Tópicos.
4. El panel lateral y el detalle del tópico muestran la misma descripción.
5. G1 y G6 siguen en verde.

## 7. Plan de trabajo

| Paso | Horas |
|---|---|
| `loadTopicCounts` y pruebas unitarias | 2.5 |
| Sustituir en web (Tópicos, Overview, PDF, descripción B) | 2.5 |
| Sustituir en lambdas (correos, ai-tasks, alertas) y desempates | 2.5 |
| Un solo origen de la descripción | 1.5 |
| G7 en vivo, prueba estática y despliegue de 3 lambdas + web | 2.5 |

## 8. Riesgos

- **Cifras que se mueven.** Los movimientos de tópicos del Semanal, las descripciones y los briefings bajarán al dejar de contar pertinencia «baja». Medir antes y después en las tres agencias y avisar al equipo antes del Semanal del viernes.
- **Agencia con bandera estricta:** hoy sus correos y PDF usan H; al unificar cambian. Confirmar qué agencias están en `UNIVERSE_STRICT_AGENCIES` antes de desplegar.
- Se despliegan tres lambdas (`eco-weekly-report`, `eco-ai-tasks`, `eco-metrics-calculator`): comparar cada bundle vivo contra la rama antes de subir.

## 9. Preguntas abiertas

1. Regla de 4.1: ¿correos y Overview mantienen el orden por tema principal y añaden «aparece en N» (recomendado), o pasan a ordenar por «Aparece en»?
2. ¿Aceptamos que los movimientos de tópicos del Semanal bajen al excluir pertinencia «baja»?

### Decisiones (13-dic-2026)

- Correos y Overview conservan el orden y los porcentajes por **tema principal** y añaden, en gris, «aparece en N».
- **Un solo filtro ya**: el Semanal, las descripciones de tópico, los resúmenes y la alerta de crisis dejan de contar la pertinencia baja, igual que el panel.
- Medición de la semana 6–12 dic (menciones con tema principal, antes → después): DDEC 198 → 148, DF 285 → 232, Gobernadora 974 → 737. El orden de los primeros tópicos no cambia en ninguna de las tres.
- Queda para una segunda entrega: «Otros tópicos» sin doble conteo en la tabla compartida, tópicos solo secundarios en esa tabla, el filtro de subtópico con `topicMode` y la comprobación en vivo G7.
