# Ingesta de Brandwatch ante rachas de 429

> Cómo `eco-ingestion` se comporta cuando Brandwatch responde 429, por qué, y
> cómo compartir el limitador con `biq-ingestion` (diseño, **no implementado**).

## Por qué existe

La cuota de la API de Brandwatch es de ~30 requests cada 10 minutos **por
cuenta**. La comparten `eco-ingestion`, `biq-ingestion` (BrandIQ usa el mismo
token) y cualquier llamada manual a la API. Los 429 **también consumen cupo**:
reintentar rápido, o durante mucho rato, dentro de una racha la prolonga.

Hasta el 28-oct-2026 cada request reintentaba hasta 11 veces con esperas de
hasta 45 s (≈5 min de esperas por query) y, cuando una query agotaba los
reintentos, la corrida seguía con las demás, que repetían la escalera. Con el
lambda en concurrencia reservada 1 y un cron cada 5 minutos, una racha de 429
produjo corridas de 676 s y 759 s: Gobernadora y DF estuvieron sin ingesta de
15:00 a ~15:45Z. Los crons que caían durante una corrida larga se descartaban
(invoke-config asíncrono: 0 reintentos, edad máxima 120 s).

## Qué hace ahora

El **modo** de la corrida decide su plan (`infra/lambda/ingestion/run-guard.ts`,
`planRun`):

| Modo | Cuándo | Intentos por request | Presupuesto de reloj | Pacing | Tope de requests | Techo de cuota |
|---|---|---|---|---|---|---|
| `incremental` | cron de 5 min, minutos 0, 5, 10… (sin parámetros) | 3 (esperas 15 s y 30 s) | 3 min | ninguno | 7 (cupo de ECO: 14 por ventana de 10 min; era «ninguno») | 24 |
| `refresh` | cron diario de 07:00Z (`refreshLastHours` ≤ 72; hoy 48) | 3 (esperas 15 s y 30 s) | 12 min | 1 request cada 30 s | 12 (era 24; con páginas de 500 pide 6–8) | 24 |
| `backfill` | ventana explícita (`backfillStartDate`) o `refreshLastHours` > 72 | 11 (2 s·2ⁿ, tope 45 s: la escalera histórica) | 14 min | ninguno | ninguno | ninguno |

Todos los presupuestos se recortan además a lo que le queda al lambda menos 60 s
(`context.getRemainingTimeInMillis()`), de modo que una corrida termina con
resumen en vez de morir por timeout.

Detalle de los reintentos (`packages/brandwatch/src/resilience.ts`,
`decideRetry`):

- Un 429 espera `Retry-After` si viene (segundos o fecha HTTP; antes una fecha
  daba `NaN` y reintentaba al instante), si no 15 s · 2ⁿ⁻¹ con tope de 30 s.
- Un `Retry-After` mayor que el tope **no se trunca** en las políticas acotadas:
  esperar menos de lo que Brandwatch pide solo gasta otro request en un 429
  seguro. Se abandona en el acto. (La política larga sí trunca, como antes.)
- No se duerme una espera que no deje tiempo para el request siguiente dentro
  del presupuesto.
- 5xx: 2 s · 2ⁿ⁻¹ dentro del mismo límite de intentos. 401/403: sin reintento.

### Ceder con la cuota vista (ING-01, nov-2026)

Brandwatch devuelve en cada respuesta `x-rate-limit-used`: lo que la cuenta
ENTERA (ECO, BrandIQ y llamadas a mano; los 429 también cuentan) lleva gastado
en la ventana móvil de 10 min. Es un contador compartido que ya existe, así que
no hace falta infraestructura para coordinarse: cada ingesta lo lee y deja de
pedir antes de llegar al límite.

- El cliente lo lee tras CADA respuesta (`parseQuotaUsed`) y lo pasa a
  `RunBudget.observeQuota`.
- `RunBudget.acquire()` lanza `BrandwatchBudgetError('quota-ceiling')` si la
  última lectura es ≥ techo (`QUOTA_CEILING = 24` en `run-guard.ts`) y tiene
  menos de 60 s. El handler lo trata como cualquier presupuesto agotado: abre
  el cortacircuitos, lo que falta no se sondea y va primero en la corrida
  siguiente.
- Un 429 con la cuenta ya en el techo no se reintenta: se rinde en el acto
  (`Rate limited: giving up (quota-ceiling)`).
- La primera petición de cada corrida siempre sale (todavía no hay lectura).
- **Falla abierto**: sin cabecera, o con un valor que no es un entero, no se
  observa nada y la corrida se comporta como antes.
- El backfill manual no tiene techo (se hace con las ingestas en pausa).

El techo de 24 deja 6 de las 30 peticiones como reserva. Es el número que debe
usar también `biq-ingestion`; el reparto completo está en
`spec-ing-01-ingesta-limites-brandwatch.md` (sección 2.4), pendiente de acuerdo
con BrandIQ.

### Reparto de la cuota de Brandwatch (propuesto 17-nov-2026; pendiente de BrandIQ)

Sobre las 30 peticiones por 10 min de la cuenta:

| Quién | Cupo |
|---|---|
| ECO en vivo | 14 |
| BrandIQ en vivo | 10 |
| Reserva: tropiezos y llamadas a mano | 6 |

- **Una query caída cuesta una petición:** la corrida incremental no reintenta
  un 5xx ni una petición sin respuesta (`INCREMENTAL_RETRY`,
  `maxServerErrorAttempts: 1`); el reintento es la corrida de 5 min después.
  Con 3 intentos, en la caída de Brandwatch del 17 al 18-nov (502 durante 5
  horas) dos o tres queries caídas habrían gastado las 7 peticiones y dejado
  sin sondear a las sanas. Los 429 conservan sus 3 intentos; el refresh diario
  y el backfill no cambian. Límite conocido: una petición colgada tarda 45 s en
  rendirse, así que cuatro colgadas en una corrida agotan los 180 s de
  presupuesto y las dos últimas esperan a la siguiente.
- **Tope propio de ECO:** 7 peticiones por corrida incremental
  (`INCREMENTAL_MAX_REQUESTS` en `run-guard.ts` = `ECO_QUOTA_SHARE` 14 entre 2
  corridas por ventana). Lo cuenta ECO y no depende de la cabecera: en
  producción `x-rate-limit-used` marca ~8 con ECO sola gastando 12 por ventana,
  así que el techo de 24 por sí solo no reparte. La corrida que necesita una
  octava petición se corta ahí (`request cap reached (7 requests`), la query a
  medias guarda lo encolado y lo que falta va primero en la corrida siguiente.
  Una corrida cortada cuenta en `CorridaAbortada`: si pasa a diario, el cupo se
  quedó corto.
- **Techo de cesión:** 24 en los dos productos (BrandIQ hoy usa 28).
- **Una query nueva** cuesta 2 peticiones por ventana: con 6 queries ECO gasta
  12; cabe una séptima, no una octava.
- **Llamadas a mano:** hasta 5 por ventana sin pausar nada; para más, las dos
  ingestas en concurrencia 0 y 11 min de espera.
- **Crons:** ECO en los minutos 0, 5, 10… (`cron(0/5 * * * ? *)`), BrandIQ en
  los 2, 7, 12… (`cron(2/5 * * * ? *)`); `infra/lib/ingestion-schedule.ts`.
  Trabajo de fondo: ECO 07:00 UTC; BrandIQ 09:30, 12:00 y 12:15 UTC.
- **Quién lo cambia:** Alejandro y quien lleve BrandIQ, en los dos repos a la
  vez.

La propuesta completa, con lo que se le pide a BrandIQ y cómo se verifica, está
en `propuesta-reparto-cuota-brandwatch-brandiq.md`.

### Tiempo máximo por petición

Cada `fetch` lleva `AbortSignal.timeout` de 45 s, recortado a lo que le queda a
la corrida. Una petición que no responde se trata como un 5xx: backoff corto
dentro del mismo límite de intentos, y si se agotan falla solo esa query. Antes
un `fetch` colgado se saltaba el presupuesto (1-nov: 302 s con tope de 180 s).

### Cortacircuitos

`RunBreaker` (`run-guard.ts`) se abre con el **primer** fallo que implica que
ningún request más va a pasar:

- una query agotó sus reintentos por 429 (`BrandwatchRateLimitError`, con
  `reason`: `attempts-exhausted`, `retry-after-too-long` o `budget-exhausted`);
- se agotó el presupuesto de la corrida (`BrandwatchBudgetError`: `deadline`,
  `request-cap` o `quota-ceiling`, la cesión por cuota de arriba).

Abierto, el handler **no sondea** las queries que faltan (sus cursores quedan
intactos y la próxima corrida las retoma) y las lista en el resumen. Los demás
errores (5xx de una query, DB, SQS) siguen sin abrirlo: afectan solo a esa
query, como antes. El lambda responde 200 aunque aborte; la señal está en el
log.

### Cursor ante un fallo a media paginación

Con reintentos acotados un 429 a mitad de una query pasa más a menudo que antes
(la escalera larga a veces "esperaba" la ventana de cuota y terminaba). Para que
eso no impida avanzar a un backlog grande, el handler **compromete el cursor con
lo ya encolado** cuando la query falla en la página N (`cursorToCommit` con
`partial: true`): el cursor solo refleja páginas completas y encoladas, así que
es un punto de reanudación válido. Con fallos de encolado nunca avanza; en
backfill nunca se toca.

### Orden de las queries

Con el cortacircuitos, lo que queda al final del recorrido es lo que se queda
sin sondear. Si el orden fuera siempre el de la tabla (DDEC → Gobernadora → DF),
serían siempre las mismas. Por eso el handler arma una lista plana con las
queries de **todas las agencias** y la recorre de la que **lleva más tiempo sin
servirse** a la más reciente (`orderQueryJobs`, `infra/lambda/ingestion/query-order.ts`):

1. `ingestion_cursors.last_run_at` ascendente. Sin fila de cursor (nunca
   servida) va primero.
2. Si empatan, `last_mention_date` más viejo.
3. Si siguen empatadas, el orden original (estable; sin datos de nadie el
   orden es el de siempre).

La clave es `last_run_at` y no `last_mention_date` a propósito: la fecha de la
mención más reciente depende del volumen de la query, no de cuánto se sondeó.
Una query muy activa (DF, DDEC) siempre tiene el cursor a minutos y una
tranquila siempre lo tiene viejo, así que ordenar por cursor dejaría a las más
activas —las más caras— al final del recorrido para siempre. `last_run_at` sube
cada vez que la query se sirve y se queda atrás cuando se salta, de modo que el
hueco rota: lo que el cortacircuitos se saltó hoy va primero en la próxima
corrida.

Detalles:

- **Una corrida sin menciones también cuenta como servida.** `updateCursor`
  solo se llama cuando hay menciones; para que una query tranquila no parezca
  desatendida por horas, esa corrida hace `UPDATE ingestion_cursors SET
  last_run_at = NOW() WHERE query_id = $1` (`touchCursor`, `shouldTouchCursor`).
  No mueve el cursor ni cuenta menciones; si falla, solo avisa (la query ya
  encoló todo lo que traía). Una query sin fila de cursor no tiene qué tocar y
  sigue "nunca servida" hasta que traiga menciones.
- **Un fallo a media paginación** compromete el cursor parcial (ver arriba) y
  eso también sube `last_run_at`: hubo avance, la query cuenta como servida.
- **Si no se puede leer `ingestion_cursors`**, se conserva el orden de la tabla
  y la corrida sigue (es una optimización del reparto de cuota, no parte de la
  ingesta).
- **Backfill manual**: conserva el orden de la tabla (ventana explícita).
- **Refresh de 07:00Z**: usa el mismo orden, pero no lo rota por sí mismo (no
  toca cursores ni `last_run_at`). Si alguna vez topara con el tope de 24
  requests, saltaría casi siempre las mismas; hoy cabe holgado (~19).
- El log trae una línea `Query order: ddecpr:…, df:…` con el orden de la corrida.

### Lookback de la corrida incremental (8 h)

Cada corrida incremental pide `[cursor − lookback, ahora]`: el cursor es la
fecha de la mención más reciente y Brandwatch indexa con retraso (mediana ~3 h
en web, p90 ~7 h), así que lo que llega tarde queda "detrás" del cursor y sin
lookback solo lo recogería el refresh de 07:00Z. El lookback se paga entero en
cada corrida: es la palanca más directa sobre la cuota.

`INCREMENTAL_LOOKBACK_MS` pasó de **12 h a 8 h** (29-oct-2026). Medición que lo
sustenta:

- **Costo con 12 h**: 11–13 requests por corrida (6 queries, una página mínima
  cada una; Gobernadora 4 páginas, DF 2, la principal de DDEC 2–3) = 22–26 de
  los ~30 por 10 min, compartidos con `biq-ingestion`. El 29-oct 07:15Z DF
  agotó sus 3 intentos.
- **Qué ocupa las páginas**: los *shells* de X (sin fecha ni texto, nunca se
  hidratan) son el 83 % de los resultados de Gobernadora (325 de 390) y el 81 %
  de DF (180 de 221) en las páginas crudas de S3. Crecen con las horas de
  ventana igual que lo demás.
- **Estimado por lookback** (requests por corrida; piso = 6, una por query):
  12 h → 11–13; **8 h → ~8** (Gobernadora 3, DF 1, DDEC principal 1–2); 6 h →
  ~7 (Gobernadora 2). De 8 h a 6 h solo se ahorra ~1 request más.
- **Qué se pierde**: menciones que Brandwatch indexa con más de 8 h de rezago
  ya no entran en la corrida siguiente, esperan al refresh de 07:00Z (hasta
  ~24 h más tarde); no se pierden. Con las ingestas incrementales del 28-oct
  15:05Z → 29-oct 15:00Z de DDEC y Gobernadora (sin la hora 07Z, sin artículos
  con fecha sin hora; n = 319): 8 h dejaría fuera el ~6.6 %, 6 h el ~10.7 %,
  10 h el ~0.6 %. Muestra chica y de un solo día: si el realtime empeora,
  revisar esto primero.
- **Dónde se nota el recorte**: sobre todo en las fuentes con más rezago (nota
  de DDEC, no-noticias de Gobernadora); Facebook/Instagram y las noticias de
  Gobernadora casi no cambian (≥ 91 % llega en ≤ 6 h).

Medir de nuevo (SELECT sobre `mentions`: `ingested_at − published_at` de las
ingestas `brandwatch` fuera de la hora 07 UTC) y comparar contra la línea base
de `project_ingestion_cursor_shells` antes de tocar el valor.

Alternativas que no se hicieron (más grandes que este cambio):

1. **Lookback en dos niveles**: 6 h en cada corrida y 12 h solo en la de la hora
   en punto. Promedia ~7 requests por corrida (11 una vez por hora) y lo tardío
   entra en ≤ 1 h; necesita una regla sobre el minuto de la corrida.
2. **No pedir los shells de X**: filtrar por `pageType` en la petición de
   Brandwatch quitaría ~80 % de los resultados de Gobernadora y DF (y sus
   páginas) sin perder ninguna mención con texto. Hay que verificar con la API
   (en una ventana con la ingesta pausada, 429s incluidos) si el filtro admite
   exclusión o hay que listar los tipos que sí interesan.

### Tamaño de página: 500 (4-nov-2026)

La cuota se cuenta en **peticiones**, no en menciones, y con `pageSize: 100` cada
ventana pagaba una petición por cada 100 resultados, shells de X incluidos. Con
`PAGE_SIZE = 500` (`infra/lambda/ingestion/index.ts`) cada ventana de 8 h cabe en
UNA página (Gobernadora ~300 resultados, DF ~110–220, el resto menos): la corrida
incremental baja al **piso de una petición por query** (~6; antes ~8 y hasta
11–13 en la hora pico), y el refresh de 07:00Z de ~19 requests (DF solo, 12
páginas) a ~8, con lo que acaba en ~4 min en vez de ~9–10 y deja de llenar la
ventana de 30.

Qué lo sustenta. BrandIQ, que comparte con ECO el token y la cuota, leyó el 2-nov
sus dos consultas a 500 por página: 12 peticiones, 4.449 menciones, ventanas de 5
a 45 días, ninguna página corta (la API admite hasta 5.000) y un 504 pasajero que
el reintento resolvió. También se vio dónde NO conviene: un filtro raro
(`pageType=review`) sobre 180 días con página de 500 dio 504 en 2 de 3 y 4 de 4
intentos (el servidor recorre casi toda la ventana para llenar la página y el
gateway corta a ~30 s). Las ventanas de ECO son de 8 h o 48 h y sin filtro: la
forma ligera.

Qué NO cambia y qué conviene saber:

- `MAX_PAGES_PER_RUN` sigue en 20, que es un tope de PETICIONES por query; a 500
  son hasta ~10.000 menciones por query y corrida (antes ~2.000).
- Un 5xx agotado a 500 sólo falla esa query (`classifyFailure` lo trata como
  `other`: no abre el cortacircuitos) y el cursor no pasa de lo ya encolado.
- Se ve en el log: `[run] mode=incremental requests=N` (el piso es el número de
  queries) y `Query X: M mentions in P pages` (P = 1 casi siempre). Si aparecen
  `Server error 504` seguidos en la misma query, es la señal para volver a 100
  (una línea: `PAGE_SIZE`).
- `docs/COLA-BRANDWATCH.md` de BrandIQ lleva la medida y el diseño de una cola
  común de peticiones para las dos ingestas.

### Refresh diario de 07:00Z

Era el disparador habitual de la espiral: ~19 requests en 20 s. Ahora va a un
request cada 30 s (≤ 20 req/10 min, deja ~10 de cuota a `biq-ingestion`) y con
techo de 24 requests, que se alcanza dentro de su presupuesto (23 × 30 s <
12 min). El de hoy (~19) cabe holgado; el refresh dura ≈ 9–10 min y, como tiene
concurrencia 1, el cron de 5 min de esas horas (03:00 en Puerto Rico) se descarta
solo, como ya ocurría con cualquier corrida larga.

Como el refresh repite cada día la misma ventana de 48 h, abandonarlo a medias
(429, tope, presupuesto) no pierde menciones: mañana vuelve a cubrirlas.

## Cómo verlo en producción

Líneas de log (CloudWatch, grupo `/aws/lambda/eco-ingestion`):

| Línea | Significa |
|---|---|
| `Run plan: mode=… maxAttempts=… budget=…s pacing=…ms maxRequests=…` | plan con el que arrancó la corrida |
| `Query order: agencia:query, …` | orden en que se sirven las queries de la corrida (la más desatendida primero) |
| `Rate limited. Waiting …ms before retry n/m` | un 429 con reintento |
| `Rate limited: giving up (reason) after n/m attempts` | una query agotó sus reintentos |
| `ABORTED por cortacircuitos (…); N queries sin sondear: …` | el cortacircuitos se abrió; lista lo que no se sondeó |
| `[run] mode=… requests=N elapsed=Ns` | cierre de cada corrida |
| `CUOTA-USADA max=N techo=24` | lo más alto que la API dijo de la cuota de la cuenta en la corrida (no sale si no vino la cabecera) |
| `Request timeout (…ms). Waiting …` | una petición no respondió a tiempo y se reintenta |
| `{"_aws":{…},"Modo":…}` | línea de métricas (EMF) de la corrida, ver «Señal de salud» |
| `cursor avanzado a … con las N páginas encoladas antes del fallo` | avance parcial tras un fallo a media paginación |

Para contar corridas abortadas (Logs Insights):

```
fields @timestamp, @message
| filter @message like /ABORTED por cortacircuitos/
| sort @timestamp desc
```

## Señal de salud y alarmas (ING-01)

El lambda responde 200 aunque aborte o fallen todas las queries, así que
`Invocations` y `Errors` no dicen si la ingesta trae datos. Al cierre de cada
corrida el handler escribe una línea EMF (`infra/lambda/ingestion/run-metrics.ts`)
y CloudWatch saca de ella estas métricas, namespace `ECO/Ingesta`, sin
dimensiones y también por `Modo`:

| Métrica | Qué es |
|---|---|
| `QueriesSondeadas` | queries que completaron su sondeo, con o sin menciones |
| `QueriesFallidas` | queries con error más las que el cortacircuitos dejó sin sondear |
| `CorridaAbortada` | 1 si se abrió el cortacircuitos |
| `Avisos429` | respuestas 429 recibidas |
| `Peticiones` | peticiones hechas a Brandwatch |
| `CuotaUsadaMax` | el `x-rate-limit-used` más alto visto (solo si vino la cabecera) |
| `MinutosSinSondeoMax` | antigüedad del `last_run_at` más viejo entre las queries, medido al empezar (no en backfill) |

La línea va por `process.stdout.write`, no por `console.log`: el `console.log`
de Lambda antepone timestamp y request id y CloudWatch solo extrae métricas de
una línea que sea JSON puro.

Alarmas (`infra/lib/monitoring-stack.ts`, a `eco-alerts-ops`):

| Alarma | Condición | Sin datos |
|---|---|---|
| `eco-ingesta-callada` | `FILL(Sum(QueriesSondeadas), 0) < 1` en 11 periodos de 1 min | fallo |
| `eco-ingesta-query-desatendida` | `Max(MinutosSinSondeoMax) > 15` en 5 min (era 60 hasta OPS-04, nov-2026) | no cuenta |
| `eco-ingesta-429-dia` | `Sum(Avisos429) ≥ 10` en 24 h | no cuenta |

`eco-ingesta-callada` usa `FILL(…, 0)` a propósito: con «sin datos = fallo» a
secas y 2 periodos de 5 min tardó 19.6 min en el simulacro del 13-nov, porque
con datos faltantes CloudWatch espera a que todo su rango de evaluación esté
vacío. Once minutos en cero toleran una corrida saltada. Con esta definición
el segundo simulacro avisó a los 12.3 min de la última corrida.

**Cierre de la base con tiempo máximo.** El 15-nov el refresh de las 07:00 UTC
terminó sus sondeos en 3 min y se quedó en `client.end()` hasta el timeout de
900 s: 20 min sin ingesta y una corrida sin línea de métricas. Desde entonces
el cierre va por `closeClientWithin` (`infra/lambda/ingestion/db-close.ts`):
espera 5 s, y si no vuelve escribe `DB-CIERRE-COLGADO`, destruye el socket y la
corrida sigue. Buscar esa marca en los logs dice cuántas veces pasa.

Un backfill manual de más de 10 min publica su línea solo al terminar y puede
disparar `eco-ingesta-callada` mientras corre: es esperado.

## Dónde está cada cosa y cómo se prueba

| Qué | Dónde |
|---|---|
| Política de reintentos, `Retry-After`, pacing, `RunBudget`, errores tipados | `packages/brandwatch/src/resilience.ts` |
| Cliente (usa lo anterior; `fetch` inyectable para pruebas) | `packages/brandwatch/src/client.ts` |
| Modo y plan de la corrida, deadline, techo de cuota, cortacircuitos | `infra/lambda/ingestion/run-guard.ts` |
| Línea de métricas de la corrida | `infra/lambda/ingestion/run-metrics.ts` (pruebas: `infra/test/ingestion-run-metrics.test.ts`) |
| Cursor (incluye `cursorToCommit` y `shouldTouchCursor`) | `infra/lambda/ingestion/cursor.ts` |
| Orden de las queries (más desatendida primero) | `infra/lambda/ingestion/query-order.ts` |
| Orquestación | `infra/lambda/ingestion/index.ts` |
| Pruebas puras y del cliente (reloj y `fetch` falsos) | `infra/test/ingestion-resilience.test.ts` |
| Pruebas del orden de las queries | `infra/test/ingestion-query-order.test.ts` |
| Pruebas del handler completo (AWS, `pg`, `fetch` y reloj simulados) | `infra/test/ingestion-handler.test.ts` |

```bash
cd infra && npx jest test/ingestion
```

Ninguna prueba llama a Brandwatch (consumiría la cuota de producción).

Para ajustar un parámetro (intentos, esperas, presupuesto, pacing, tope) se
edita la constante correspondiente (`BOUNDED_RETRY` / `LONG_RETRY` en
`resilience.ts`; `PLANS` en `run-guard.ts`) y se redespliega el lambda con
esbuild + `update-function-code` (ver `CLAUDE.md`). No hay variables de entorno
ni cambios de CDK.

## Limitador compartido con `biq-ingestion` (diseño de oct-2026; sustituido)

> **Nov-2026:** las opciones A y B de abajo (tabla DynamoDB) ya no se van a
> construir. La cabecera `x-rate-limit-used` es el contador compartido y las dos
> ingestas ceden al verla en el techo (ver «Ceder con la cuota vista»). Queda
> vigente la opción C (reparto escrito) y, como ítem aparte, que los crons de
> ECO pasen por el planificador de BrandIQ (`docs/COLA-BRANDWATCH.md`, fase 5).
> El texto se conserva como registro del análisis.

### Problema

Cada lambda mide solo su propio tráfico. `eco-ingestion` ya no gasta cupo a lo
tonto, pero no puede saber cuánto gasta `biq-ingestion` ni al revés, y la racha
del 24–28-oct afectó a ambos a la vez (BrandIQ, con tres intentos y abandono,
registró miles de avisos 429 en 72 h). Tampoco ve las llamadas manuales: el
28-oct la racha empezó con ~16 llamadas a la API a mano, sobre una ingesta sana.

Lo que se sabe: mismo token y misma cuota (~30/10 min por cuenta); BrandIQ tiene
su propio manejo (3 intentos y abandona). **No está en este repo**: antes de
implementar hay que confirmar dónde vive su código y su stack, cuántos requests
hace por 10 min, y el calendario de su cron.

### El punto de enganche

Todo request de `eco-ingestion` pasa por `RunBudget.acquire()` (pacing, tope y
hora límite). Un limitador compartido es una implementación más de esa misma
interfaz (`acquire(): Promise<void>`, que espera o lanza
`BrandwatchBudgetError`) que se pasa por `BrandwatchConfig.budget`; el cliente no
cambia. En `biq-ingestion` habría que adoptar el mismo contrato (≈60 líneas, o
compartir el paquete si el código se puede traer a este monorepo).

### Opciones, de menos a más estado

**C. Reparto estático (sin infraestructura nueva).** Acordar presupuestos
fijos por llamador, p. ej. eco ≤ 14 requests/10 min, biq ≤ 10 y 6 reservados
para operadores, y que cada lambda los aplique con su propio pacing. Es lo único
que se puede hacer hoy sin tocar AWS. No reacciona a rachas ni a uso manual, y
hay que estimar bien el consumo real de ambos.

**A. Cool-down compartido (recomendada como primer paso con estado).** Un solo
ítem que dice "no llamar a Brandwatch hasta T":

- Tabla DynamoDB on-demand `bw-rate-limit`, ítem `scope = "brandwatch-account"`
  con `blockedUntil` (epoch s).
- Escritura: cuando un lambda agota sus reintentos por 429 (hoy el
  `BrandwatchRateLimitError`) hace `UpdateItem SET blockedUntil = :t` con
  condición `attribute_not_exists(blockedUntil) OR blockedUntil < :t`, con
  `:t = ahora + max(Retry-After, 11 min)`. Los 11 min son la ventana de 10 más
  1 de margen: es lo que midió la recuperación manual del 28-oct (11 min de
  silencio desde el último evento de cualquiera de los dos).
- Lectura: al inicio de cada corrida (una lectura fuertemente consistente) y, si
  se quiere, en cada `acquire()`. Con `blockedUntil` en el futuro la corrida
  termina sin hacer ningún request.
- Efecto sobre lo que implementa este PR: hoy, durante una racha larga, cada
  corrida de 5 min gasta 3 requests (que cuentan como 429) para descubrir que
  sigue bloqueado. Con el cool-down gastaría 0, y biq también se frena en cuanto
  eco lo detecta.

**B. Cupo compartido con ventana (limitador completo).** Cada request hace
`UpdateItem ADD used :1` sobre el ítem de la ventana de 10 min
(`window#<floor(epoch/600)>`, con TTL) con la condición `used < :cap`
(p. ej. 24, no 30: se desconoce si la ventana de Brandwatch es fija o
deslizante). Atributos por llamador (`eco`, `biq`) permiten reservar cupo a
cada uno y dejar un remanente común. Si la condición falla: esperar a la
siguiente ventana o rendirse según el presupuesto del llamador. Costo: una
escritura DynamoDB por request (~6 mil/día, centavos). Un limitador de ventana
fija deja pasar ráfagas en el cambio de ventana; el pacing local sigue siendo
necesario.

**D. Un solo punto de salida.** Una cola SQS FIFO con un único consumidor que
hace todas las llamadas a Brandwatch. Es la más sólida, pero obliga a reescribir
a los dos productores; no se justifica mientras A o B alcancen.

### Recomendación y orden

1. **C ya**: fijar y documentar el reparto con el equipo de BrandIQ (cero
   infraestructura).
2. **A** cuando haya sitio para tocar AWS en ambos stacks: tabla + permiso
   `dynamodb:GetItem/UpdateItem` a los dos roles + una clase de ~50 líneas.
3. **B** solo si, con A, siguen apareciendo choques fuera de las rachas de 429.

Reglas para cualquiera de las opciones:

- **Fallar abierto**: si DynamoDB no responde, loguear y seguir sin limitador;
  la ingesta no debe depender de un servicio auxiliar.
- Las llamadas manuales a la API deben pasar por el mismo limitador (un script
  que use `RunBudget`/el limitador), no por `curl`.
- Mantener el pacing y los topes locales de este PR: el limitador compartido los
  complementa, no los reemplaza.

## Seguimiento (fuera de este cambio)

- **Rotar el orden del refresh**: el orden por antigüedad ya está (ver arriba),
  pero el refresh no actualiza `last_run_at`, así que con tope de requests
  saltaría siempre las mismas. Hoy no topa; si pasara, haría falta guardar
  cuándo se refrescó cada query (columna nueva o tabla aparte).
- **Timeout del lambda** (CDK): 15 min → 3–4 min para el cron incremental
  (hoy el presupuesto de 3 min lo hace cumplir en código; el timeout es la red
  de seguridad) y alarma de "ingesta callada" (BrandIQ ya la tiene).
- ~~Timeout por request~~ y ~~métrica propia~~: hechos en ING-01 (ver «Tiempo
  máximo por petición» y «Señal de salud y alarmas»).
