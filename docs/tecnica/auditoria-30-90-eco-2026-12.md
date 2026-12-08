# Auditoría 30 vs 90 días · ECO (paquete B2)

Medido el 8-dic-2026 a las 13:33 de Puerto Rico, en sólo lectura, con
`scripts/auditoria-30-90.ts`. Responde a la sección 3 de
`spec-pendientes-2026-12-08.md`: de las diez causas que salieron de leer el
código, cuáles ocurren con datos reales, cuánto mueven la cifra y cuáles son un
error.

Caso de trabajo: **DF**, Overview a `30D` y a `3M` (90 días). Comprobación
resumida en DDECPR y Gobernadora.

```bash
set -a && source <(grep -E '^(export )?AWS_' /Users/alegut/MyApps/eco_populicom/.env) && set +a && \
  node_modules/.bin/tsx scripts/auditoria-30-90.ts --agencias df,ddecpr,gobernadora --bundle --out <carpeta>/auditoria.json
```

El script importa `metrics.ts`, `coverage.ts` y `dates.ts` del worktree y los
corre contra `eco-migration` `custom-query`: las métricas de abajo salen del
código real, no de una copia de la fórmula. Las consultas de las rutas se
reprodujeron leyendo `apps/web/src/app/api/*`; ninguna ruta se llamó.

## Qué está desplegado

| Pieza | En producción | Contra `origin/main` (fb4f01d) |
|---|---|---|
| Web (`eco-web`) | imagen `82329d7` (#200), desplegada el 7-dic | un commit detrás (#201) |
| `eco-ai-tasks` | bundle del **8-oct-2026**, igual al commit `7f6c250` (#133) | 22 de 30 fuentes distintas, todas explicadas por un commit: es atraso, no drift. `index.ts` va 2 commits detrás (los dos de WP-8) |
| `COMPOSER_WEB_AGENCIES` | **no definida** en la web ni en el lambda | — |
| `UNIVERSE_STRICT_AGENCIES` | **no definida** en la web | — |

El bundle vivo no trae el motor de redacción: ni `composer_version` ni
`MAX_COMPOSER_WINDOW_DAYS` aparecen en su `index.js`.

## El caso: DF a 30 y a 90 días

| | 30D | 3M (90 días) |
|---|---|---|
| Ventana (incluye hoy) | 9-nov → 8-dic | 10-sep → 8-dic |
| Periodo anterior | 10-oct → 8-nov | 12-jun → 9-sep |
| Días del anterior dentro de la cobertura (empieza el 15-jul) | 30 de 30 | **57 de 90** |
| Menciones | 1,501 | 7,252 |
| Menciones del anterior | 2,404 | 1,615 |
| Cambio de volumen que se pinta | −37.6 % | **+349 %** (por día cubierto: +184 %) |
| Neto (anterior) | −53.7 (−59.2) | −57.7 (−26.4) |
| Riesgo de crisis (anterior) | **0.291 Elevado** (0.465) | **0.958 Crisis** (0.207) |
| «Lo usual» contra lo que se mide el riesgo | 44.1 % de negativas | 24.2 % de negativas |
| De dónde sale «lo usual» | referencia larga, 11-ago → 8-nov | 30 días previos, 11-ago → 9-sep (780 menciones) |
| Severidad · velocidad | 0.583 · 0 | 0.916 · 1 |
| Salud de marca | 4.4 / 10 | 3.7 / 10 |
| Muestra que lee el modelo (20 menciones) | 11-nov → 23-nov | 22-sep → 20-oct; **ninguna de los últimos 30 días** |
| Último texto guardado | 5-nov → 4-dic, del 4-dic | 5-sep → 3-dic, del 3-dic |
| Motor y modelo del texto | legacy · Opus 4.6 | legacy · Opus 4.6 |

Lo que el usuario ve como «no cuadra» en DF son tres cosas, por este orden:

1. **El riesgo pasa de Elevado a Crisis** al cambiar de 30 a 90 días. A 30 días
   la base son los 30 días anteriores, que ya eran crisis (60.2 % de negativas),
   y la regla V5.3 la cambia por la referencia larga (44.1 %). A 90 días la base
   son el 11-ago → 9-sep, de antes de la crisis (24.2 %): la ventana entera es
   la crisis medida contra la calma.
2. **Los cambios a 90 días salen inflados**: el periodo anterior empieza el
   12-jun y DF se recoge desde el 15-jul. +349 % de volumen, +75 puntos de
   riesgo y −31.2 de neto se calculan contra 57 días de 90.
3. **El texto de 90 días habla de septiembre y octubre**: las 20 menciones de
   muestra se eligen por interacción en toda la ventana y a 90 días caen todas
   entre el 22-sep y el 20-oct. El de 30 días habla de noviembre.

## Veredicto por causa

| # | Causa | Veredicto | Evidencia (DF 30D / 3M) |
|---|---|---|---|
| 1 | El texto de 90 días lo escribe otro motor | **No ocurre** (hoy). Difiere por diseño en la muestra | Las 531 filas de los tres cachés tienen `composer_version` NULL y `claude-opus-4-6`. La bandera no existe en producción y el lambda vivo es del 8-oct, sin motor. Mismo prompt, misma muestra de 20: 1.33 % de la ventana a 30D y 0.28 % a 90D |
| 2 | El periodo anterior de 90 días cae antes de la cobertura | **Difiere por error** | 57 de 90 días cubiertos. Volumen +349 % (por día cubierto +184 %), riesgo +75 pts, neto −31.2. A 30D, 30 de 30. DDECPR y Gobernadora: 90 de 90 (cobertura desde ene-2025); a 90 días ninguna cruza el 20-abr |
| 3 | El riesgo se mide contra otra base | **Difiere por diseño**, sin rotular | 0.291 Elevado contra 44.1 % / 0.958 Crisis contra 24.2 %. Gobernadora también cambia de base (25.0 % corta / 19.3 % larga) sin cambiar de banda |
| 5 | Las pantallas no usan la misma ventana | **Coincide** en la SPA, salvo dos: una por error leve y una por error | Tabla de abajo. Lista de Menciones +1 / +9. Agregados del lambda +297 (19.8 %) / +1,179 (16.3 %) |
| 6 | El resumen ejecutivo calcula sin el filtro de universo | **Coincide** hoy; error latente | 1,501 = 1,501 y 7,252 = 7,252 con y sin universo estricto: no hay menciones sin pertinencia. La ruta no pasa `uopts`, pero la bandera está apagada |
| 8 | El texto guardado envejece más a 90 días | **Difiere por diseño**, impacto bajo | Tras generar entraron 11–14 menciones de 1,570 (umbral 79) y 14 de 7,278 (umbral 364). Gobernadora, misma llegada tardía de ~116: 4.4 % a 30D y 1.6 % a 90D |
| 9 | Narrativas en ventanas de 21 días | **Difiere por diseño**; no depende del selector | La pantalla no recibe periodo (mapa de 26 semanas que termina ayer). Menciones con historia: 42.2 % / 36.9 %. 12 historias duran más de 21 días en las dos |
| 10 | La nube compara contra otra referencia | **Difiere por diseño**; en DF la referencia de 90D es parcial | 90 días de referencia (6,531 menciones) a 30D; 180 a 90D, de los que 57 tienen datos (1,615 menciones: el 22 % de la ventana que se compara) |

Las filas 4 y 7 son de BrandIQ.

### Causa 5 en detalle: qué ventana usa cada superficie

Todas las rutas que la SPA llama reciben la misma ventana: N días de Puerto
Rico que terminan **hoy**, con el día en curso parcial. Lo que el spec daba por
distinto, medido:

| Superficie | Ventana | DF 30D | DF 3M | DDECPR 30D / 3M | Gobernadora 30D / 3M |
|---|---|---|---|---|---|
| Overview y eco-data (tejas) | hoy | 1,501 | 7,252 | 656 / 2,622 | 2,753 / 7,476 |
| Sentimiento y Geografía (análisis) | hoy: la SPA les manda `from`/`to` de eco-data | = | = | = | = |
| Menciones · lista | móvil: ahora − N×24 h, sin medianoche | +1 | +9 | +4 / +7 | +12 / +43 |
| Respaldo «cerrada ayer» de `sentiment/analysis` y `geo/analysis` (sólo si llega `period` sin fechas; la SPA no lo hace) | ayer | −11 | −1 | +16 / +13 | +14 / +72 |
| Lambda · totales del prompt | hoy, días de PR | = | = | = | = |
| Lambda · mismo universo cortado en UTC | UTC | +1 | 0 | +2 / 0 | +6 / +9 |
| Lambda · autores, fuentes, municipios y emociones (UTC **y sin filtro de pertinencia**) | UTC | **+297 (19.8 %)** | **+1,179 (16.3 %)** | +508 (77 %) / +1,380 (53 %) | +998 (36 %) / +2,722 (36 %) |
| Narrativas | propia | — | — | — | — |

- «Sentimiento y Geografía cierran ayer» **no ocurre**: las dos rutas tienen
  ese respaldo, pero la SPA siempre manda las fechas de `D.PERIOD`.
- El corte en UTC del lambda existe y mueve menos del 0.3 %. Lo que mueve la
  cifra en esas cuatro consultas es que cuentan también la pertinencia baja:
  en DF a 90 días «Online News» sale con 3,046 menciones en el prompt y 2,317
  en el tablero.
- Copias del mapa de periodos: la canónica es `PERIOD_DAYS` de
  `packages/shared/src/dates.ts`. Quedan **cuatro copias en el servidor**
  (`eco-data/route.ts:38`, `eco-geo/route.ts:15`,
  `eco-topic-description/route.ts:74`, `exec-overview/route.ts:43`) y el espejo
  del cliente (`shell.js:86`, necesario). Las cuatro dicen 30 y 90 para `30D` y
  `3M`; difieren en otras claves (`2M` falta en dos, `24h/7d/30d/90d` sobran en
  dos) y `eco-data` cae a 30 días en silencio con una clave desconocida.

## Hallazgos que no estaban en la tabla

- **La muestra del texto no se reparte en el tiempo.** `loadSamples` toma las
  20 menciones de más interacción de toda la ventana. A 90 días: DF 0 de 20 en
  los últimos 30 días, DDECPR 4 de 20, Gobernadora 11 de 20. Es la razón por la
  que el texto de 90 días no se parece al de 30, más que el motor.
- **El texto del periodo se corta a media frase.** `index.ts:1143` hace
  `.slice(0, 1400)` sobre el HTML. 259 de 363 textos miden exactamente 1,400
  caracteres y 257 de ellos no terminan en punto. Por largo de ventana: 166 de
  254 (hasta 7 días), 59 de 65 (8 a 31) y 34 de 44 (más de 31).
- **El riesgo «anterior» de DF a 90 días (0.207) no tiene base.** Antes del
  12-jun no hay snapshots dentro de la cobertura, así que se calcula sólo con
  la severidad absoluta. Se arregla con el arreglo 1.
- **La cobertura de DF empieza el 15-jul**, no el 28-jul que dice `CLAUDE.md`:
  el histórico de Brandwatch llenó los días intermedios.

## Arreglos, por impacto y riesgo

| # | Causa | Arreglo | Prueba | Impacto | Riesgo |
|---|---|---|---|---|---|
| 1 | 2 | Guarda de periodo anterior. En `packages/shared/src/coverage.ts`, una función `prevWindowBaseline(coverage, prevStartYmd, prevEndYmd)` que devuelva si el anterior está entero dentro de la cobertura (y, para neto y riesgo, después de `SENTIMENT_SERIES_START`). Usarla en `apps/web/src/app/api/overview/route.ts` (`totalMentionsDelta`, `totalMentionsDeltaDisplay`, `deltaVsPrev`, `crisis.prevWindow`), `eco-data/route.ts` (`snapDeltas`, `deltaDisplay`, `display.velocity`), `exec-overview/route.ts`, `lib/mentions/composition.ts` y `generatePeriodInsightsFor` de `infra/lambda/ai-tasks/index.ts`: sin base entera se pasa `prev = null` y `formatDelta` ya escribe «sin base». De paso, quitar el `: (total > 0 ? 100 : 0)` de `overview/route.ts:209`, que pinta +100 % cuando el anterior es cero | `coverage.test.ts`: cobertura 15-jul, anterior 12-jun → 9-sep da «sin base»; 10-oct → 8-nov da base. Prueba de contrato de `/api/overview` con ese caso | Alto: DF +349 %, +75 pts, −31.2 | Bajo |
| 2 | 5 y 6 | Universo y día de PR en los agregados del lambda. En `infra/lambda/ai-tasks/aggregates.ts`, las cuatro consultas de `buildPeriodAggregates` (municipios, autores, fuentes, emociones), `loadSamples` y `loadMetricInsightContext`: sustituir `published_at >= $2::date AND < $3::date + 1 day` por los bordes de `aggregations/pr-range.ts` y añadir `universeFilterSql(opts, 'm.')` | `infra/test` con cliente espía: toda consulta a `mentions` del lambda lleva el predicado de universo y bordes de PR | Medio: 16–77 % en las cifras de fuentes y autores que lee el modelo | Medio: obliga a desplegar `eco-ai-tasks`, que arrastra WP-8 (inerte sin la bandera) y los cambios de prompts desde el 8-oct. Comparar el bundle antes |
| 3 | 1 | Repartir la muestra en el tiempo cuando la ventana pasa de 31 días: en `loadSamples`, partir la ventana en tercios y tomar las de más interacción de cada uno. Es decisión de producto: la alternativa es dejarlo y rotular «lo más comentado del periodo» | Unitaria de la función que reparte (pura); prueba del SQL con cliente espía | Alto en la lectura del texto: DF 0 de 20 en el último mes | Medio: cambia el texto; mismo despliegue que el 2 |
| 4 | 3 | Rotular la base del riesgo (B4). `calculateMetrics` ya devuelve `crisisBaselineNegShare`; añadir a `crisis` en `overview/route.ts` el porcentaje, las fechas de la base y si es la corta o la larga, y pintarlo en el detalle de riesgo de `screens.js`. No cambia la fórmula. Si se quiere que 30 y 90 días compartan base, es otra decisión y pide backtest | Contrato de `/api/overview`: `crisis.baseline` presente y coherente con `loadHistoryBeforeWindow` | Alto en comprensión; no cambia cifras | Bajo |
| 5 | extra | Cortar el texto en fin de oración. `infra/lambda/ai-tasks/index.ts:1143` y `:1487`: sustituir `.slice(0, 1400)` por un corte en el último punto dentro del tope, medido sobre el texto visible | Unitaria: un texto de 1,600 caracteres termina en punto y no parte una etiqueta | Medio: 257 textos cortados | Bajo; mismo despliegue que el 2 |
| 6 | 5 | Una sola función de ventana. `apps/web/public/eco-prototype/screens.js` `baseParams()` (línea 1567): mandar `from`/`to` de `ecoDataWindow()` como ya hace `analysisParams()`; y en `apps/web/src/lib/mentions/query.ts:276` sustituir la ventana móvil por `resolveWindow`. Borrar las cuatro copias de `PERIOD_DAYS` e importar la de `@eco/shared`; cambiar el respaldo `closedWindowYmdInTZ` de `sentiment/analysis` y `geo/analysis` por `resolveWindow` | `lib/mentions/query` : `period=3M` da los bordes de `resolveWindow`. Prueba que falle si aparece `const PERIOD_DAYS` en `apps/web/src/app/api` | Bajo: +1 a +43 menciones (≤ 0.6 %) | Bajo |
| 7 | 6 | Pasar `uopts` en `apps/web/src/app/api/eco-executive-summary/route.ts:220-221` y en sus cuatro cargadores (`loadSamples`, `loadTopMunicipalities`, `loadTopAuthors`, `loadTopicHalves`); lo mismo en `lib/ai-cache-freshness.ts`, que lleva el universo histórico escrito | Añadir la ruta a `contracts/universe-routes.test.ts` | Nulo hoy; evita la diferencia el día que se encienda `UNIVERSE_STRICT_AGENCIES` | Bajo |
| 8 | 10 | Recortar la referencia de la nube a la cobertura en `apps/web/src/lib/terms/query.ts` y devolver los días efectivos para rotularlo («comparado con los 57 días anteriores») | Unitaria del cálculo de `refDays` con cobertura | Bajo; sólo cuentas recientes | Bajo |

Sin arreglo, sólo rótulo (B4): causa 8 (el umbral del 5 % es proporcional a
propósito; una ventana que termina hoy se regenera además cada hora al verla)
y causa 9 (Narrativas no sigue el selector).

## Qué no se pudo comprobar

- **Las rutas HTTP en vivo.** Van detrás de sesión. Los totales por superficie
  son las consultas de cada ruta reproducidas en SQL; el mapa de ventanas es
  una lectura del código (`SUPERFICIES` en el script) y hay que actualizarlo si
  una ruta cambia.
- **El texto de hoy.** Nadie ha abierto el Overview de DF a 30 ni a 90 días
  desde el 3 y 4 de diciembre: no hay fila para la ventana que termina el
  8-dic. No se invocó `eco-ai-tasks` para generarla. La comparación de textos
  es de las filas del 3 y 4-dic.
- **El contenido de los textos.** Se midió motor, modelo, fecha, largo y
  muestra; no se leyó cada texto contra sus cifras.
- **El motor nuevo a 30 días contra el legacy a 90.** No se puede medir porque
  el motor nunca ha escrito una fila. El día que se encienda
  `COMPOSER_WEB_AGENCIES`, la causa 1 pasa a ocurrir tal como la describe el
  spec: motor hasta 31 días, legacy a 90.
- **Si la web desplegada (`82329d7`) difiere de `main` en estas rutas.** Va un
  commit detrás (#201); se leyó el código del worktree, no la imagen.
- **6M, 1A y Max.** Fuera del encargo. Por fechas, a 6M el periodo anterior de
  DDECPR y Gobernadora cruza el quiebre de serie del 20-abr y el de DF queda
  entero antes de la cobertura.
- **Brandwatch.** No se llamó: cuánto de lo que «entró después» es llegada
  tardía y cuánto es relleno no se distingue desde la base.
