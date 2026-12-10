# Notas para Claude Code (este repo)

Esta guía evita re-descubrir el flujo de despliegue cada vez. Está enfocada al
agente, no al humano. Si algo cambia, actualízalo aquí.

---

## ⚠️ Drift bundle-vs-git (léelo antes de redeployar un lambda)

Los bundles desplegados pueden contener código que NO existe en ninguna rama
(deploys desde worktrees nunca pusheados). Casos conocidos (QA 2026-06-10):

- `eco-ingestion`: **sin drift desde el 28-oct-2026** (#147 y #150). El
  bundle vivo sale de `infra/lambda/ingestion/*.ts` + `packages/brandwatch/src`:
  se comprobó con el fuente embebido en el `index.js.map` del bundle vivo
  (idéntico a `main`) y con el árbol de git del merge. La versión de junio
  (runProgressiveBackfill, makeRateLimiter, bw_request_log, backfill_cursors)
  ya no está desplegada y `deployed-snapshot/` ya no existe: no hay nada que
  portar. Compara igual antes de redeployar (ver abajo): el `.map` trae
  `sourcesContent`, así que el diff contra git es exacto.
- `eco-migration`: el bundle live tiene acciones extra (`backfill-topics`,
  `seed-default-alert-rules`, …) que el fuente no tiene. Para añadir una
  acción: descargar bundle (`aws lambda get-function … Code.Location` + curl
  + unzip), editar el JS, `node --check`, re-zip, `update-function-code`.

**Antes de redeployar cualquier lambda**: descarga el bundle vigente y compara
contra tu rama; busca features que solo existan en el bundle.

**⚠️ `pg` va BUNDLEADO, no externo** (verificado 12 ago 2026 en
`eco-weekly-report`): el zip desplegado es un solo `index.js` sin
`node_modules/`, así que el driver `pg` está compilado dentro (388 KB de los
cuales ~170 KB son pg). Si compilas con `--external:pg` el bundle baja a
~217 KB y el lambda **revienta en runtime** en `await import('pg')`. Externaliza
solo `@aws-sdk/*` (lo provee el runtime nodejs22) y `pg-native`.

**Cómo comparar bundles sin sourcemap** (el de weekly-report ya no lo trae):
extrae los literales de string de 14+ chars de ambos y diffea los conjuntos.
Los que solo estén en el vivo son drift real; ignora las rutas-comentario
`node_modules/...` de esbuild, que cambian según el cwd del build.

**Staleness ≠ drift**: si git tiene features que el bundle no, redeployar las
ARRASTRA. Chequea `git log <commit-del-bundle>..HEAD -- <archivos que usa el
lambda>` y decide si quieres shippearlas en tu deploy. Al 12 ago 2026 el bundle
vivo de `eco-weekly-report` correspondía a #89 y main ya iba en #93.

**Bundling desde worktree**: el symlink `node_modules/@eco/*` resuelve al
working tree del monorepo principal (sucio). Usa SIEMPRE
`--alias:@eco/shared=<worktree>/packages/shared/src/index.ts` (ídem
`@eco/shared/src/bedrock` y `@eco/database`) y rutas ABSOLUTAS del worktree
(`W=$PWD` se rompe cuando el harness resetea el cwd).

---

## Comportamientos de producto confirmados (no son bugs)

- Correos de reporte (jul 2026): el DIARIO ("[Diario] …", ventana rolante de
  7 días cerrados) se envía TODOS los días a las 6 AM PR; el SEMANAL
  comparativo ("[Semanal] …", semana vs anterior) solo los viernes a las
  3:00 PM PR (weekly_send_dow=5, weekly_send_hour_local=15, weekly_enabled).
  El viernes llegan AMBOS, cada uno a su hora.
- `admin/diagnostics` cuenta menciones SIN filtrar `is_duplicate` a propósito.
- Reglas de alerta de crisis: las 3 agencias tienen `crisis_threshold`
  (0.4/0.5/12h). aaa y gobernadora notifican solo a agutierrez@ hasta que el
  cliente confirme destinatarios (seed del QA 2026-06-10).
- Cron diario `eco-processor-reprocess-unclassified-manual` (08:30 UTC) es
  TEMPORAL: bórralo cuando un deploy de CDK EcoWorkers cree
  `ProcessorReprocessUnclassifiedDaily` (ya está en workers-stack.ts).
- `report_configs.recipients` es **UNA sola lista para el diario Y el semanal**
  (`infra/lambda/weekly-report/index.ts` la lee igual para los dos tipos). No
  hay destinatarios por tipo: meter a alguien ahí le manda AMBOS correos. Si
  alguien debe recibir solo uno, la salida es una regla de EventBridge con
  invocación dirigida y `recipients` override — el handler ignora hora y día
  cuando el payload trae `agencySlug`.
- Cron `eco-weekly-report-ddecpr-vero-manual` (viernes 19:00 UTC = 3:00 PM AST)
  es exactamente eso: manda el SEMANAL, sin el diario, a las clientas externas
  del DDEC — hoy `vero@eficiencia.pr.gov` y `leslie.diaz@ddec.pr.gov` (ambas
  rol analyst). **El nombre se quedó con "vero" pero la regla ya sirve a
  varias**: para añadir a alguien, `aws events put-targets` con la lista
  completa de `recipients` (put-targets REEMPLAZA el target, no hace merge).
  Está FUERA de CDK, igual que el cron del processor. Bórrala si algún día
  existen listas por tipo, o si se decide meterlas en
  `report_configs.recipients`. A quien metas aquí, ponle también
  `users.weekly_report_optin = true` o el correo de bienvenida no sabrá que
  recibe el semanal.
- `eco-narrative-cluster` corre con timeout 900s y env
  `NARRATIVE_CANDIDATE_POOL_LIMIT=12000` (cap del DBSCAN O(n²)).

---

## Stacks AWS

CDK gestiona ocho stacks en `us-east-1`, cuenta `863956448838`. Ver
`infra/lib/`:

| Stack | Contenido |
|---|---|
| `EcoNetwork` | VPC, subredes, security groups |
| `EcoDatabase` | RDS PostgreSQL + Secrets Manager (`DB_SECRET_ARN`) |
| `EcoAuth` | Cognito user pool |
| `EcoStorage` | S3 buckets (assets, exports) |
| `EcoMessaging` | SQS, SNS |
| `EcoWorkers` | Lambdas: `eco-ingestion`, `eco-processor`, `eco-weekly-report`, `eco-alerts`, `eco-metrics-calculator`, `eco-migration` |
| `EcoCompute` | ECS service (Next.js web app) |
| `EcoMonitoring` | CloudWatch alarmas y dashboards |

---

## Despliegue desde un worktree

Las credenciales AWS, GitHub token y demás secretos están en `.env` del
monorepo principal (`/Users/alegut/MyApps/eco_populicom/.env`). El usuario
autorizó usarlos directamente. Resumen de variables relevantes:

- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION` — IAM user
  `agutierrez@populicom.com` con permisos para CDK, Lambda invoke, SES.
- `GITHUB_TOKEN` — para push y abrir PRs vía REST API (`gh` CLI no está
  instalado).

### Setup inicial del worktree (una vez)

Los worktrees creados con `git worktree add` no tienen `node_modules` propio.
Symlinkar al del monorepo principal funciona para typecheck pero **no para
CDK bundling** porque los workspaces (`@eco/shared`, `@eco/database`) se
resuelven al monorepo principal y no al worktree.

```bash
ln -sfn /Users/alegut/MyApps/eco_populicom/node_modules \
  /Users/alegut/MyApps/eco_populicom/.claude/worktrees/<worktree>/node_modules
```

**Arreglo para que `cdk synth`/`diff`/`deploy` funcione desde el worktree**
(ago-2026): en vez de copiar archivos al monorepo principal, poner un override
de resolución en `infra/node_modules/@eco`. Node y esbuild suben directorio por
directorio buscando `node_modules`, así que `<worktree>/infra/node_modules`
gana antes de llegar al symlink de la raíz:

```bash
W=/Users/alegut/MyApps/eco_populicom/.claude/worktrees/<worktree>
mkdir -p $W/infra/node_modules/@eco
for p in shared database brandwatch; do ln -sfn $W/packages/$p $W/infra/node_modules/@eco/$p; done
```

Sin esto, `cdk diff <cualquier-stack>` revienta al bundlear EcoWorkers —
CDK sintetiza TODA la app, así que un `@eco/shared` stale en el monorepo
principal rompe el diff de stacks que no tienen ni un lambda (ej. EcoAuth),
con errores del tipo `No matching export in packages/shared/src/index.ts`.
Ventaja sobre el patrón de `git checkout origin/<branch> -- <files>`: no toca
el working tree del monorepo principal (que suele tener trabajo sin commitear).

### Deploy de un cambio del worktree (Lambdas, infra)

Patrón seguro: copiar los archivos del worktree al monorepo principal con
`git checkout origin/<branch> -- <files>` (sin cambiar HEAD), deployar, y
restaurar con `git checkout HEAD -- <files>`. Esto evita re-engineering de
node_modules.

```bash
# 0) Push tu branch para que esté en origin
cd <worktree> && git push -u origin <branch>

# 1) Sincronizar los archivos relevantes al monorepo principal sin tocar HEAD
cd /Users/alegut/MyApps/eco_populicom
git fetch origin <branch>
git checkout origin/<branch> -- \
  packages/shared/... \
  infra/lambda/... \
  apps/web/...
# ↑ lista los archivos que CDK necesita bundlear

# 2) Deploy desde el worktree (cdk lee tsconfig del worktree, pero bundling
#    resuelve npm packages contra /Users/alegut/MyApps/eco_populicom)
cd /Users/alegut/MyApps/eco_populicom/.claude/worktrees/<worktree>/infra
set -a && source /Users/alegut/MyApps/eco_populicom/.env && set +a
/Users/alegut/MyApps/eco_populicom/node_modules/.bin/cdk diff <Stack>
/Users/alegut/MyApps/eco_populicom/node_modules/.bin/cdk deploy <Stack> \
  --require-approval never

# 3) Limpiar el monorepo principal (revierte los archivos a HEAD/main)
cd /Users/alegut/MyApps/eco_populicom
git checkout HEAD -- packages/shared/... infra/lambda/... apps/web/...
```

`cdk list` desde `infra/`:
```
EcoNetwork EcoDatabase EcoAuth EcoStorage EcoMessaging EcoWorkers EcoCompute EcoMonitoring
```

Deployar solo el stack que tocaste; los demás dicen "There were no
differences" pero CDK los re-evalúa. Tiempo típico de un `cdk deploy
EcoWorkers` con cambio de código de Lambda: 30–45 segundos.

---

## Ingesta de Brandwatch y 429

Cuota de BW: ~30 req/10 min por cuenta, compartida con `biq-ingestion` y con
cualquier llamada manual; los 429 también gastan cupo. `eco-ingestion` ya NO
reintenta 11 veces por query: el modo de la corrida (`incremental` / `refresh`
diario de 07:00Z / `backfill` manual) fija intentos, presupuesto de reloj,
pacing y tope (`infra/lambda/ingestion/run-guard.ts`,
`packages/brandwatch/src/resilience.ts`), y la primera query que agota sus
reintentos por 429 aborta el resto de la corrida (cortacircuitos; busca
`ABORTED por cortacircuitos` en el log). Las queries de TODAS las agencias se
recorren de la que lleva más tiempo sin servirse a la más reciente (clave:
`ingestion_cursors.last_run_at`, no `last_mention_date`; ver
`infra/lambda/ingestion/query-order.ts` y la línea `Query order:` del log), así
que lo que el cortacircuitos se salta hoy va primero mañana; el backfill manual
conserva el orden de la tabla. La corrida incremental re-escanea 8 h hacia
atrás del cursor (`INCREMENTAL_LOOKBACK_MS` en `index.ts`; era 12 h): cada hora
de más cuesta páginas de cuota y lo que ocupa las páginas son los shells de X
de Gobernadora y DF; lo más tardío lo recoge el refresh de 07:00Z. Pide a **500 por página** (`PAGE_SIZE` en `index.ts`, era 100; 4-nov-2026): cada ventana de 8 h cabe en una página y la corrida baja al piso de ~6 requests (una por query). Detalle,
parámetros y el diseño del
limitador compartido con BrandIQ (no implementado) en
`docs/tecnica/ingesta-brandwatch-429.md`. Las pruebas
(`infra/test/ingestion-*.test.ts`) simulan `fetch`, AWS y el reloj: ninguna
llama a Brandwatch, y tú tampoco la llames al probar.

---

**Reparto de la cuota con BrandIQ (propuesto 17-nov-2026):** ECO 14, BrandIQ
10 y 6 de reserva sobre 30 peticiones por 10 min. En código: 7 peticiones por
corrida incremental (`INCREMENTAL_MAX_REQUESTS`), techo de cesión 24, cron en
los minutos 0, 5, 10… (`infra/lib/ingestion-schedule.ts`; BrandIQ en los 2, 7,
12…). Una query nueva cuesta 2 por ventana: cabe una séptima, no una octava.
Llamadas a mano: hasta 5 por ventana; para más, pausar las dos ingestas y
esperar 11 min. El cron vivo se cambia con `aws events put-rule`, nunca con
`cdk deploy EcoWorkers`. Detalle en `docs/tecnica/ingesta-brandwatch-429.md`.

## Migraciones de DB

Drizzle vive en `packages/database/src/migrations/`. **NO** corre
automáticamente en deploy: es un sistema separado. La forma actual de
aplicar cambios:

1. **Drizzle puro** (futuro): `drizzle-kit push` desde `packages/database`.
   No verificado en este repo todavía.

2. **Lambda `eco-migration`** (hoy): tiene acciones hardcoded
   (`migrate-and-seed`, `create-reports-schema`, `welcome-email-columns`…).
   Si añades una migración 0NNN_*.sql, súbela también como nueva acción aquí
   o usa `custom-query` (solo SELECT). **`exec-write` NO acepta DDL**: solo
   UPDATE/INSERT/DELETE, así que un `ALTER TABLE` obliga a parchear el bundle
   (descargar, editar el JS, `node --check`, re-zip, `update-function-code`).
   Haz la acción idempotente de verdad: `welcome-email-columns` comprueba en
   `information_schema` si la columna ya existía ANTES del ALTER y solo
   entonces corre el backfill, para que reinvocarla sea no-op.

3. **Self-heal idempotente desde el lambda principal** (lo que usamos
   para el reporte semanal): el lambda `eco-weekly-report` tiene
   `ensureReportsSchema()` que ejecuta UPDATEs idempotentes condicionados
   al estado antiguo. Se ejecuta cada hora con el cron de EventBridge.
   Patrón para futuras migraciones DDL/DML "una sola vez": condiciona el
   UPDATE a un estado detectable (ej. `WHERE timezone = 'America/Bogota'`)
   para que sea no-op tras la primera corrida.

### Unicidad de `mentions`: por agencia, no global (oct 2026)

La llave es `(agency_id, bw_resource_id)` (índice `mentions_agency_bw_resource_uq`),
no `bw_resource_id` solo: una nota que coincide con las queries de DOS agencias
trae el mismo resourceId en cada proyecto, y con el UNIQUE global la copia de
la segunda se descartaba en silencio. Todo SQL que busque una mención por
resourceId debe filtrar también por `agency_id` (ver `lambda/lib/mention-keys.ts`;
lo usan el processor, `mention-import` y `scripts/import-bunker-xlsx.ts`).
Se aplica con la acción `mentions-unique-per-agency` de `eco-migration`
(`status` | `add` | `drop`, ver `lambda/lib/mentions-unique.ts`), en este orden:
`add` → desplegar `eco-processor` → `drop`. Antes del `drop` el processor
nuevo solo falla en menciones nuevas-para-su-agencia que ya existen en otra
(23505; SQS reintenta); después del `drop` el processor VIEJO ya no puede
escribir (su `ON CONFLICT (bw_resource_id)` no encuentra índice): el rollback
es hacia adelante. La acción responde "success" aunque no haga nada: verifica
con `status` o `pg_indexes`.

### Inspección rápida de la DB

```bash
aws lambda invoke \
  --function-name eco-migration \
  --payload '{"action":"custom-query","query":"SELECT ..."}' \
  --cli-binary-format raw-in-base64-out /tmp/q.json
cat /tmp/q.json | python3 -c 'import json,sys; d=json.load(sys.stdin); print(json.loads(d["body"]))'
```

Solo SELECT. Para UPDATE/INSERT, agrega una acción al `eco-migration` o
usa el self-heal pattern descrito arriba.

---

## Agencias con exportes importados (Bunker) y DF por Brandwatch (oct 2026)

**DF — Departamento de la Familia** (`slug='df'`, id `ee0a3e3c-…`) nació el
16-oct-2026 alimentada SOLO por exportes xlsx de Bunker. **Desde el
22-oct-2026 entra por Brandwatch** (proyecto `1998412396` «DF - Departamento
de la Familia», query monitor `2004156405`, histórico desde 1-oct-2025, sin
muestreo, idiomas es/en, excluye 19 países hispanos) con
`brandwatch_query_ids = [-1001, 2004156405]`: el `-1001` se conserva para
poder seguir importando exportes como complemento (X, TikTok y YouTube, que
Brandwatch casi no trae). El boolean y su diseño (anclas, contexto de las
siglas ambiguas: «acuden» es verbo, «asume» también) viven en
`brandwatch-archive/df-2004156405.json` y `scripts/df-boolean-emulator.py`
(genera el boolean y lo emula sobre un corpus para medir recall antes de
editar la query).

- **Cómo la reconoce el pipeline**: los queryId NEGATIVOS son fuentes
  importadas (`isImportQueryId`). eco-ingestion se los salta (no existen en
  la API) y eco-processor los mapea a la agencia. Una agencia sin proyecto y
  solo con queryIds negativos es «importada» (`coverage.importFed`: reportes
  cortados al último exporte, «Datos hasta…»); con proyecto, la ingesta es
  continua aunque además importe. Archivada = sin proyecto NI query
  (`isArchivedAgency`, SGPR y AAA tienen `[]`).
- **Qué trae Brandwatch vs Bunker** (16-jul → 21-oct-2026, 4,394 vs 6,150
  publicaciones; 2,569 en ambas): BW cubre ~80% de lo «alta» de Bunker en
  Facebook, noticias e Instagram y suma bluesky/reddit/blogs; NO trae X (llega
  como cascarón sin texto/URL/fecha, ~120/día, el processor lo descarta),
  TikTok ni casi YouTube (sí los comentarios). Para tener esas redes hay que
  seguir importando exportes de Bunker como complemento.
- **Backfill de una query sin gastar cuota**: `scripts/enqueue-bw-backfill.mjs`
  encola en SQS menciones ya descargadas de `/data/mentions` (pageSize 5000,
  por semanas) y deja las páginas crudas en S3. El `eco-ingestion` pagina de a
  100: un histórico grande cuesta cientos de llamadas contra 30/10 min.
  Tras editar el boolean, NO descargues hasta `percentComplete = 100`: durante
  el re-indexado faltan días enteros (pasó con el pico de la crisis de DF).
- **Sin duplicados entre fuentes**: en una agencia con las dos fuentes
  (`mixedSources` en eco-processor), una mención cuya publicación
  (`mentionPlatformKey`, ±3 días) ya está en la base se descarta ANTES del
  NLP (log `Drop-same-publication`). Segunda red solo para Facebook y solo
  contra la otra fuente: misma página y mismo segundo (±2 s), porque Bunker
  entrega los reels como `/reel/<id>` y Brandwatch como `/posts/<otro id>`.
  Los comentarios (`&lc=` en YouTube, `#channels_comment_` en Facebook) son
  publicaciones propias. El plan de importación hace el cruce por clave en la
  otra dirección.
- **Importar un exporte nuevo — vía normal: Configuración → Importar
  menciones** (solo admin, capacidad `import_mentions`). Se sube el xlsx, la
  pantalla muestra la vista previa (nuevas / ya cargadas / repetidas en el
  archivo, por día y por red) y al confirmar el lambda `eco-mention-import`
  hace el ETL completo con avance visible: encolar a 90/min → esperar al
  processor → snapshots + `evaluateCrisis`. Estado en la tabla
  `mention_import_jobs` (NO `mention_imports`: esa es un resto de mayo-2026
  con otro esquema, sin uso). El lambda vive fuera de CDK de momento (creado a
  mano el 22-oct-2026 con rol propio `eco-mention-import-role`; declarado en
  workers-stack.ts); el web necesita la inline `EcoWebMentionImport` del task
  role (S3 `bunker/*` + invoke). Redeploy: esbuild con
  `--alias:@eco/shared=<worktree>/packages/shared` (directorio, para que
  resuelva `@eco/shared/src/xlsx-lite`) + `update-function-code`.
- **Dedup** (idempotente): por resourceId (hash de la URL normalizada, único
  global) y por publicación (`mentionPlatformKey`: id del post en X/FB/IG/YT/
  TikTok, así la misma publicación con otra URL tampoco entra), contra la base
  en la ventana del archivo ± 3 días y dentro del mismo archivo. Las
  republicaciones con el mismo texto (FB+IG del mismo medio) SÍ entran: son
  publicaciones distintas y el processor las marca `is_duplicate`.
- **Por terminal** (mismo plan, mismo dedup):

```bash
set -a && source /Users/alegut/MyApps/eco_populicom/.env && set +a
node_modules/.bin/tsx scripts/import-bunker-xlsx.ts --file <exporte.xlsx> --agency df --dry-run
node_modules/.bin/tsx scripts/import-bunker-xlsx.ts --file <exporte.xlsx> --agency df --per-minute 90
```

  El script, al terminar, espera a que el processor vacíe la cola, recalcula
  los snapshots de los días importados (tramos de 15 días) y pide
  `evaluateCrisis` en el último tramo: las reglas de crisis se evalúan en los
  últimos 3 días importados (el barrido de 5 min solo mira HOY) sin repetir un
  `trigger_day` ya alertado. Narrativas, briefings y cuerpo de artículos los
  recogen sus crons.
- **Cobertura** (`@eco/shared/coverage.ts`): la historia de las métricas
  arranca en el inicio de la cobertura continua (primer día con menciones en
  4 de 7; DF = 28-jul), no en los snapshots en 0 de antes de recolectar. En
  una agencia importada, Diario y Semanal terminan en el último día que el
  último exporte cubre entero y solo salen si entró un exporte desde el último
  envío de ese tipo; el dashboard muestra «Datos hasta …» y avisa cuando la
  ventana incluye días sin cargar.
- **Formato de Bunker** (ver `@eco/shared/bunker-import.ts`): DATE+TIME en
  UTC−3; URL_PHOTO es una miniatura del imgproxy de Bunker con la URL
  original tras `/plain/` (se usa la original); en Instagram la foto es
  siempre el logo y se descarta.
- **Taxonomía** en `DF_TOPICS` + contexto de pertinencia en
  `AGENCY_NLP_CONTEXT.df` + reglas en `TOPIC_ROUTING_RULES.df`. Si cambias un
  slug, cambia también la tabla `topics` (migración 0010).
- **Acceso y correos**: el staff de Populicom la ve por `all_agencies`; las
  usuarias del DDEC NO tienen DF (decisión del 16-oct-2026). `report_configs`
  de df con `updated_by` NOT NULL (si no, el reseed horario la apaga).

---

## AAA en pausa (22-oct-2026)

AAA se pausó para liberar el cupo de Brandwatch (la cuenta tiene **5 queries
monitor**, y estaban las 5: AAA, Banco Popular, DDECPR, Gobernadora, Medalla).
La query «Directas AAA» (`2003911540`, proyecto `1998403803`, que sigue
existiendo vacío) se BORRÓ; su definición está en
`brandwatch-archive/aaa-directas-2003911540-2026-10-22.json`. En la base:
`agencies.aaa` sin proyecto y con `brandwatch_query_ids = []` (archivada: el
dashboard conserva su histórico y avisa que no se actualiza), `report_configs`
y `alert_rules` de aaa con `is_active = false`. Para reactivarla: recrear la
query desde el archivo (POST con `startDate` dentro de la ventana de 24 meses;
Brandwatch recupera el histórico), volver a poner proyecto + query id en
`agencies`, reactivar reporte y regla, y backfill del hueco con
`{backfillStartDate, backfillEndDate, backfillQueryIds}`. Necesita un cupo
libre: hay que pausar otra o pedirle más a Brandwatch.

---

## Correos por tipo (jul 2026)

Seis correos (siete plantillas: la alerta tiene variante regla y métrica),
todos sobre el cromo «Instrumento» (sep 2026) de
`@eco/shared/email/instrument.ts`: grafito acromático, color solo en el dato,
Plex Sans + Plex Mono para las cifras, etiqueta de tipo tipográfica (solo
Alerta y Crisis llevan color, porque ahí el color ES el estado; en crisis la
BANDA decide la etiqueta vía `tagState`). `chrome.ts` quedó solo con la
identidad: `EMAIL_KIND_META` (etiqueta, tag de asunto, nota de pie),
`buildSubject` → `[Tag] SIGLAS · detalle` y `TEMPLATE_KEY_TO_KIND`.
Indicadores SIEMPRE numéricos (%, /10, con signo — paridad dashboard vía
formatMetric/formatDelta), nunca niveles verbales.

- **Gráficas en tablas HTML**, ningún correo usa QuickChart: se ven aunque el
  cliente bloquee imágenes.
- **Asuntos**: diario, semanal y nombramiento llevan el TITULAR del LLM
  (`[Diario] DDEC · <titular>`); las cifras van en la vista previa del inbox.
- **Imágenes, siempre opcionales** (sin URL no queda hueco): foto de portada
  con `loadHeroImage` (noticia con foto utilizable; og:image SOLO de
  noticias/blogs/foros, nunca de redes — sirven su logo sin sesión; el filtro
  de tipo va en SQL, porque después del LIMIT las redes tapan a las noticias),
  miniaturas con `loadMentionThumbnails` / `mentionImageUrl` (media del post).
  La media de redes mide ~130 px: va como miniatura, nunca a ancho completo.
- El cambio de VOLUMEN (total, neutral, tópicos) va en gris: no es bueno ni
  malo; el color se reserva para lo que se juzga.
- Diseño aprobado en el lienzo
  https://claude.ai/artifact/9zaLzzxn4RggKD6RhU3Y4u (página «Camino A»).

| Tipo | Asunto | Fuente | Cuándo |
|---|---|---|---|
| Diario | `[Diario]` | `eco-weekly-report` → render-daily-report | todos los días, send_hour_local |
| Semanal | `[Semanal]` | `eco-weekly-report` → render-weekly-summary | weekly_send_dow + weekly_send_hour_local (default vie 3:00 PM) |
| Alerta reglas | `[Alerta]` | `eco-alerts` → render-simple-alert | SQS por mención |
| Alerta métrica | `[Alerta]` | `eco-metrics-calculator` → render-simple-alert | evaluación diaria |
| Crisis | `[Crisis]`/`[Alerta]` | `eco-metrics-calculator` → render-crisis-alert | umbral crisis |
| Nombramiento | `[Nombramiento]` | `eco-weekly-report` → render-appointment-report | una vez, al alta de una fila en `agency_appointments` |
| Bienvenida | `[Bienvenida]` | **app web** (`/api/auth/me`) → render-welcome | una vez, al ACTIVAR la cuenta (primer ingreso) |

## Correo de BIENVENIDA (al activar la cuenta, sep 2026)

Es el ÚNICO correo que sale de la **app web**, no de un lambda. Son dos
correos y en este orden:

1. **Invitación** — la manda Cognito al crear la cuenta (plantilla branded en
   el pool, contraseña temporal, vence a los 30 días).
2. **Bienvenida** — `/api/auth/me` la dispara en el primer ingreso exitoso.

`users.welcome_email_sent_at` es el candado: se estampa al RECLAMARLA (antes
de llamar a SES) para que dos peticiones simultáneas no manden dos correos, y
vuelve a `NULL` si el envío falla, para reintentar en el próximo ingreso. Solo
se intenta cuando está en `NULL` — si no, sería un UPDATE por cada carga del
panel. La migración `0007` la estampó en las 11 filas que ya existían: **el
automatismo solo alcanza a las cuentas creadas a partir del 18-sep-2026.**

El contenido sale de la DB, no del texto: nombre, agencia (con su artículo) y
el correo periódico que de verdad recibe. Si no está en ninguna lista de
envío, el correo no le promete ninguno.

- Template: `packages/shared/src/email/render-welcome.ts`. Preview:
  `tsx scripts/preview-welcome.ts` → `apps/web/public/emails/welcome-preview.html`.
- Los GIFs los sirve la app (`/emails/welcome/gif{1,2,3}.gif`), así que el
  `assetsBaseUrl` en producción es absoluto (`https://citizenecho.com/...`).
- El envío queda en `report_send_log` con `template_key = 'welcome-v1'`, así
  que se ve en `/settings/reports` como cualquier otro correo.
- **Permiso**: el task role de ECS necesita `ses:SendEmail` sobre la identidad
  `alerts@citizenecho.com`. Está como inline policy `EcoWebSendEmail` (aplicada
  a mano) Y en `compute-stack.ts`.

### `weekly_report_optin`

`report_configs.recipients` es UNA lista para el diario Y el semanal. A quien
solo debe recibir el de los viernes se le monta una regla EventBridge dirigida
(ver abajo), invisible para la app. `users.weekly_report_optin` deja constancia
en la DB de esa suscripción fuera de banda — **no dispara nada**, solo evita que
la bienvenida prometa de más o de menos. Si montas una regla así, pon el flag.

## Correo de NOMBRAMIENTO (`agency_appointments`, ago 2026)

Correo de evento, no de calendario: se envía **una sola vez** cuando cambia el
titular de una agencia monitoreada, y cubre **desde el nombramiento hasta HOY**
(incluye el día en curso, parcial — al revés que el diario y el semanal, que
cierran en ayer). Badge y barra violeta (`EMAIL_COLORS.event`).

- **Disparo**: el mismo barrido horario de `eco-weekly-report`. Tras evaluar
  diario/semanal llama a `dispatchPendingAppointments()`, que busca filas con
  `notified_at IS NULL` y `coverage_start <= hoy` (TZ PR). **No** depende de
  `send_hour_local`: un cambio de titular no espera a las 6 AM, sale en el
  primer tick tras el alta. Estampa `notified_at` cuando el envío es `sent` o
  `no_data`; si falla, lo reintenta al tick siguiente.
- **Alta MANUAL a propósito** (no hay detección por NLP): un nombramiento es un
  hecho con fecha, y detectarlo por texto daría falsos positivos (rumores,
  "suena para el cargo", nombramientos de otras jurisdicciones). Este correo no
  puede dispararse con un rumor. Se registra con `exec-write`.
- **Comparación**: contra los MISMOS días inmediatamente ANTERIORES al
  nombramiento (no contra un periodo equivalente arbitrario), para separar el
  efecto del anuncio del nivel base de la agencia.
- **Destinatarios**: `agency_appointments.recipients` si viene con valores;
  si es `NULL`, se resuelven **en el envío** desde `users WHERE is_active` —
  así un usuario ECO nuevo recibe el próximo nombramiento sin tocar nada.
  Ojo: `report_configs.recipients` (6 direcciones) NO es la misma lista que
  los usuarios ECO (4); son conjuntos distintos.
- **`coverage_start` vs `announced_on`**: `announced_on` es el hecho (sale en la
  ficha del correo); `coverage_start` es el primer día del resumen. Se separan
  para poder incluir el arranque de la conversación cuando el relevo se venía
  cocinando antes del anuncio formal.
- **template_key** en `report_send_log`: `appointment-summary-v1`.

### Dar de alta un nombramiento

```bash
aws lambda invoke --function-name eco-migration \
  --payload '{"action":"exec-write","query":"INSERT INTO agency_appointments (agency_id, person_name, position, predecessor, announced_on, coverage_start, notes) SELECT id, '"'"'Nombre Apellido'"'"', '"'"'Cargo'"'"', '"'"'Predecesor'"'"', '"'"'2026-08-10'"'"'::date, '"'"'2026-08-10'"'"'::date, '"'"'contexto'"'"' FROM agencies WHERE slug='"'"'sgpr'"'"'"}' \
  --cli-binary-format raw-in-base64-out /tmp/ins.json
```

Deja `recipients` fuera (queda NULL) para que le llegue a todos los usuarios
ECO activos; pásalo como jsonb array para restringirlo a una lista fija.

### Probar el correo de nombramiento

```bash
aws lambda invoke --function-name eco-weekly-report \
  --payload '{"agencySlug":"sgpr","reportType":"appointment","dryRun":true}' \
  --cli-binary-format raw-in-base64-out /tmp/dry.json
```

`dryRun` NO estampa `notified_at`, así que se puede repetir. Sin
`appointmentId` toma el nombramiento más reciente de la agencia. Un envío
dirigido (`"trigger":"test"` + `recipients`) tampoco marca la fila: solo el
barrido programado lo hace.

## Vista de gabinete y lente ciudadano (dic 2026)

- **Quién entra** (`execScopeFor` en `apps/web/src/lib/agency.ts`): el staff ve
  todas las agencias; un usuario del cliente entra solo si tiene asignada la
  agencia `gobernadora` y alguna más, y ve el gabinete de LAS SUYAS. Además
  necesita la página `exec` (`users.allowed_pages` vacía = todas). El 8-dic-2026
  ningún usuario del cliente cumplía la condición: para abrirle el gabinete a
  alguien hay que asignarle Gobernadora y las demás agencias en Configuración →
  Usuarios. `/api/exec-overview` repite los dos cortes.
- **Lente ciudadano** (`apps/web/src/lib/exec/citizen-lens.ts`, campo `citizen`
  de `/api/exec-overview`, bloque bajo Tabla y Sala): la conversación en REDES
  por categoría ciudadana, misma ventana y mismo alcance que el gabinete; solo
  en ventanas de hasta 92 días. Abre con el denominador porque «redes» no es
  «la gente»: en 30 días, de 2.865 publicaciones 362 eran de personas y 1.654
  de medios. Cuenta una vez la publicación que está en dos agencias (por
  `bw_resource_id`) y no devuelve autores.
- **Tabla, Sala y Radar se leen por TEMAS desde el 8-dic-2026** (`TablaTemas`,
  `SalaTemas`, `RadarTemas` en `screens.js`), con las agencias en una tira de
  contexto. Salen de `data.citizen`; sin lente (ventana de más de 92 días) cada
  una cae a la vista por agencias de antes (`*AgenciasScreen`). Los niveles del
  Radar («Atender», «Vigilar», «En calma»: 25 % y 12 % de negativas, y 30
  negativas para «Atender») son una lectura de pantalla, no los avisos de crisis.
- **Las categorías ciudadanas son SEIS** (8-dic-2026, decisión de producto):
  Economía y Bolsillo, Servicios Básicos, Seguridad, Salud y Bienestar,
  Educación y Futuro, Gobierno e Integridad, cada una con su pregunta. Viven en
  código (`citizen-categories.ts`): un mapa escrito a mano de cada tópico de
  agencia a una categoría, con los criterios no obvios en su cabecera (Familia
  se reparte: PAN a Economía, protección de menores a Seguridad, ACUDEN a
  Educación, adultos mayores a Salud). Al añadir o renombrar un tópico, o al dar
  de alta una agencia, hay que añadirlo ahí y en la lista de la prueba. No se
  añade una séptima sin producto.
- **La portada del gabinete es el Pulso ciudadano** (`/exec/pulso`,
  `PulsoScreen`, campo `citizenPulse`, `lib/exec/citizen-pulse.ts`): las seis
  tarjetas, siempre las seis, con índice de salud, sentimiento, riesgo de crisis
  y las agencias que las mueven. Misma fórmula que las tejas de agencia
  (`calculateMetrics`) sobre las menciones de la categoría, en TODAS las fuentes
  y cualquier ventana; por eso sus conteos no coinciden con los de Tabla, Sala y
  Radar, que cuentan publicaciones en redes. Su historia se arma de las
  menciones (no hay snapshots por categoría). Una categoría sin agencias
  conectadas lo dice; con menos de 20 menciones da conteos y calla los índices.
- **Temas que vuelven**: `returnsOf` (`lib/narrative/overview.ts`) los calcula
  de las fechas de las menciones (más de 14 días de silencio y 3 o más en una
  semana). El historial de estados (`narrative_status_events`) y el posible
  linaje (`narratives.revives_narrative_id`) los escribe `eco-narrative-cluster`
  desde el 8-dic-2026; todavía no se pintan.
- **La SPA se sirve precompilada** (`/eco-prototype/dist`, la genera
  `apps/web/scripts/compile-prototype.js` en el `prebuild`) con un sello de
  caché en `index.html` (`?v=prodcNNN`): súbelo al tocar cualquier `.js` de
  `eco-prototype`.
- **Typecheck en un worktree**: además de `infra/node_modules/@eco`, hace falta
  el mismo override en `apps/web`, `packages/*` y `scripts`, o `tsc` resuelve
  `@eco/shared` al monorepo principal (viejo) y da cientos de errores falsos.

## Pantalla de Alertas (COR-04, nov 2026)

- **Quién la ve**: ya no hay lista de correos. `requireAlertsAccess` deja pasar
  a cualquier usuario activo con la página `alerts` permitida
  (`users.allowed_pages` vacía = todas). Para dejar a alguien fuera, quítale la
  página en Configuración → Usuarios. Crear o editar exige además
  `manage_alert_rules` (admin y editor).
- **Agencia**: las rutas que reciben la agencia del cliente
  (`/api/alerts/crisis-config`) la validan con `callerCanAccessAgencySlug`.
- **Tipos de regla**: `metric_threshold` y `crisis_threshold` los evalúa
  `eco-metrics-calculator`; `keyword`, `volume_spike` y `negative_sentiment`
  los evalúa `eco-alerts` por mención, con cooldown por regla
  (`cooldownHours`; por defecto 1 h, 6 h y 6 h). La lógica y la validación al
  guardar viven en `packages/shared/src/alerts/rule-eval.ts`. Sin el cooldown
  una regla mandaba un correo por mención: no lo quites.
- **Tabla de reglas**: activaciones de 30 días y último disparo salen de
  `alert_history` (en `/api/eco-data`).

## Alarmas de operación (OPS-04, nov 2026)

Todas en `infra/lib/monitoring-stack.ts`, al canal SNS `eco-alerts-ops`:

- Errores de los 12 lambdas (`eco-lambda-<nombre>-errors`). Los 9 añadidos en
  OPS-04 van por NOMBRE de función (un error en una hora; `eco-migration`
  tolera 10 porque una consulta manual mal escrita cuenta como error).
- `eco-metricas-del-dia`: 20 min sin que `eco-metrics-calculator` calcule un
  snapshot (métrica EMF `ECO/Datos · SnapshotsCalculados`).
- `eco-agencia-sin-menciones`: alguna agencia con más de 240 **minutos
  hábiles** sin menciones nuevas (`packages/shared/src/ops/freshness.ts`: la
  madrugada no cuenta, el fin de semana cuenta la mitad). El correo no nombra
  la agencia: está en el log del lambda (`[salud] <slug> lleva…`) y en la
  métrica `MinutosHabilesSinMenciones` por `Agencia`. El límite se cambia con
  la variable `FRESHNESS_LIMIT_AWAKE_MINUTES` del lambda.
- `eco-ingesta-query-desatendida` bajó de 60 a 15 min: es el aviso inmediato
  de que una agencia dejó de recibir (mira el sondeo, no las menciones, y vale
  de madrugada). La de minutos hábiles es solo la red para «el sondeo responde
  bien pero vacío».
- `eco-web-5xx` y `eco-web-5xx-balanceador`: 10 o más 5xx en 5 min.

Las métricas `ECO/Datos` solo se publican en la corrida completa del cron
(sin `agencySlug`). Desplegar monitoreo: `cdk diff EcoMonitoring` primero y
`cdk deploy EcoMonitoring --exclusively`; nunca EcoCompute.

## Correo de crisis por episodio (COR-02, nov 2026)

`eco-metrics-calculator` lleva un **episodio** por regla de crisis en
`crisis_episodes` (la tabla la crea el propio lambda): primer aviso → reavisos
cada `cooldown_hours` con el bloque «Episodio abierto» (desde cuándo y qué
cambió desde el aviso anterior) → **correo de cierre** cuando el último día
completo terminó bajo el umbral. El cierre solo sale desde las 8:00 a.m. PR y
nunca el mismo día del último aviso (la decisión vive en
`@eco/shared/crisis/episode.ts`). El cierre no se guarda en `alert_history`
(no arranca cooldown): queda en `crisis_episodes.close_*`.

- Aviso por un día ya cerrado: desde las 8:00 a.m. PR, si AYER terminó sobre
  el umbral sin ningún aviso y el cooldown lo permite, sale el aviso por ese
  día (`shouldAlertForClosedDay`), con una nota que lo explica. Existe porque
  Brandwatch entrega menciones de un día hasta horas después de medianoche y
  el aviso normal solo mira el día en curso (DF, 31-oct y 1-nov-2026).
- Foto principal: notas (news/blog/forum) negativas del día detonante y del
  anterior, buscadas aparte de la muestra de 20; se sirve desde la copia en
  `media/` (necesita `MEDIA_BUCKET` y `s3:PutObject` sobre `media/*`; sin eso
  usa la URL del medio).
- Botón: `/overview?agency=<slug>&ver=crisis` abre el detalle de riesgo de
  crisis (la SPA consume `ver` y lo quita de la URL).
- Probar sin escribir nada (usa el episodio abierto o arma uno con el último
  aviso): `{"agencySlug":"df","crisisEmail":"reaviso"}` o `"cierre"` devuelve
  `{preview:true, html}`; con `"recipientsOverride":["x@…"]` lo envía solo a
  esas direcciones. El primer aviso se prueba con `previewCrisis` o
  `forceCrisis` (este sí escribe `alert_history` y arranca cooldown).
- Vistas previas con datos mock: `scripts/preview-crisis-alert.ts` escribe
  `crisis-alert-`, `crisis-reaviso-` y `crisis-cierre-preview.html`.

## Reportes por correo (`eco-weekly-report` — diario + semanal)

- **Trigger**: EventBridge cron `cron(0 * * * ? *)` — cada hora, minuto 0
  UTC. La lambda itera `report_configs is_active = true` y envía el DIARIO
  cuando `hourInTimeZone(nowUtc, cfg.timezone) === cfg.send_hour_local`; el
  SEMANAL cuando `weekly_enabled` Y `dowInTimeZone == weekly_send_dow`
  (default 5 = viernes, convención JS getDay) Y
  `hourInTimeZone == weekly_send_hour_local` (default 15) — hora
  independiente de la del diario.
- **Horas DDEC**: diario 6:00 AM PR = 10:00 UTC; semanal viernes 3:00 PM PR
  = 19:00 UTC (AST no tiene DST).
- **Periodo**: 7 días naturales **cerrados** terminando AYER en TZ PR. El
  semanal compara además contra los 7 días anteriores a esos.
- **Recipients**: editables vía `/settings/reports` o por SQL en
  `report_configs.recipients` (jsonb array). Misma lista para ambos tipos.
- **template_key**: el diario usa `daily-sentiment-summary` (renombrado por
  self-heal desde `weekly-sentiment-summary`); el semanal se logea en
  `report_send_log` como `weekly-comparison-v1`.

### Probar sin enviar (dryRun)

```bash
aws lambda invoke \
  --function-name eco-weekly-report \
  --payload '{"agencySlug":"ddecpr","dryRun":true}' \
  --cli-binary-format raw-in-base64-out /tmp/dry.json
# semanal: añade "reportType":"weekly" al payload
python3 -c 'import json; d=json.load(open("/tmp/dry.json")); open("/tmp/preview.html","w").write(d["html"])'
open /tmp/preview.html
```

### Enviar prueba real a un solo destinatario

```bash
aws lambda invoke \
  --function-name eco-weekly-report \
  --payload '{"agencySlug":"ddecpr","reportType":"weekly","trigger":"test","recipients":["x@populicom.com"]}' \
  --cli-binary-format raw-in-base64-out /tmp/test.json
```

`recipients` en el payload **sobreescribe** la lista del config solo para
esa invocación; no toca la DB. `reportType` acepta `daily` (default) y
`weekly`.

### Iteración local de los templates (sin Lambda)

`scripts/preview-daily-report.ts`, `scripts/preview-weekly-summary.ts`,
`scripts/preview-appointment-report.ts`,
`scripts/preview-alerts.ts` y `scripts/preview-crisis-alert.ts` generan HTML
con datos mock en `apps/web/public/emails/*-preview.html`:

```bash
cd /Users/alegut/MyApps/eco_populicom
node_modules/.bin/tsx \
  .claude/worktrees/<worktree>/scripts/preview-daily-report.ts
```

Después arranca el dev server (`npm run dev -w apps/web`) y abre
`http://localhost:3000/emails/daily-report-preview.html`. **Importante**:
QuickChart sin `&v=4` muestra leyenda duplicada porque la versión por
defecto (Chart.js v2) no respeta `plugins.legend.display=false`.

---

## SES

- **Fuera del sandbox desde el 21-ago-2026** (caso `178733164900725`,
  `ReviewDetails.Status = GRANTED`). Cuota: 50,000/día, 14/seg. Ya **no** hay
  que verificar destinatarios uno por uno: SES entrega a cualquier dirección.
  Comprobar con `aws sesv2 get-account` → `ProductionAccessEnabled`.
- Antes de eso, el sandbox era la causa de que **la activación de usuarios
  nuevos no funcionara**: la cuenta se creaba en Cognito con contraseña
  temporal, pero SES rechazaba la invitación con
  `MessageRejected: Email address is not verified` y el correo nunca salía.
  Síntoma en la DB: usuario en `FORCE_CHANGE_PASSWORD` con `last_login = NULL`.
  Síntoma en `report_send_log`: `error: partial: <emails>`.
- Remitentes: `alerts@citizenecho.com` para **todo** (reportes, alertas y
  también las invitaciones/códigos de Cognito).
- **No enviar nunca desde `@populicom.com` vía SES.** Ese dominio sigue en
  Google Workspace con SPF `include:_spf.google.com ~all` (no autoriza a
  Amazon SES) y sin CNAMEs de DKIM de SES → falla SPF *y* DKIM y cae en spam.
  `citizenecho.com` sí está alineado: Easy DKIM verificado y SPF con
  `include:amazonses.com`.
- El lambda envía un correo individual por destinatario (no `BCC`) porque
  una dirección que falle tumbaría el mensaje entero si va en TO compartido.
  El loop por destinatario permite que los demás reciban aunque uno falle.
- Pendiente de DNS (GoDaddy, no lo puede hacer el agente): **falta el registro
  DMARC** en `citizenecho.com` y en `populicom.com`. Y el SPF de
  `citizenecho.com` termina en `-all` sin `include:spf.protection.outlook.com`
  — si alguien envía desde un buzón `@citizenecho.com` (el dominio recibe por
  Microsoft 365: `MX = citizenecho-com.mail.protection.outlook.com`), ese
  correo falla SPF en duro. El correo automático de ECO no se ve afectado
  porque sale por SES.

### Cognito manda sus correos por SES (gotcha de la identity policy)

El pool `eco-users` (`us-east-1_exuhIKYQ8`) usa
`EmailSendingAccount: DEVELOPER`, o sea envía por SES y no por el correo
default de Cognito (`no-reply@verificationemail.com`, que Workspace filtra).

Para que eso funcione, la identidad remitente necesita una **policy de
recurso** que autorice a `cognito-idp.amazonaws.com`. **CloudFormation no tiene
recurso para eso**, así que NO está en CDK y hay que ponerla a mano — si se
cambia el remitente y se olvida, Cognito deja de enviar del todo:

```bash
aws sesv2 create-email-identity-policy \
  --email-identity alerts@citizenecho.com \
  --policy-name AllowCognitoUserPoolSending \
  --policy '{"Version":"2008-10-17","Statement":[{"Sid":"AllowCognitoUserPoolSending","Effect":"Allow","Principal":{"Service":"cognito-idp.amazonaws.com"},"Action":["ses:SendEmail","ses:SendRawEmail"],"Resource":"arn:aws:ses:us-east-1:863956448838:identity/alerts@citizenecho.com","Condition":{"StringEquals":{"aws:SourceAccount":"863956448838"},"ArnLike":{"aws:SourceArn":"arn:aws:cognito-idp:us-east-1:863956448838:userpool/us-east-1_exuhIKYQ8"}}}]}'
# verificar:
aws sesv2 get-email-identity-policies --email-identity alerts@citizenecho.com
```

Ya está puesta en `alerts@citizenecho.com` y en `citizenecho.com`.

### Reenviar una invitación que no llegó

La contraseña temporal se generó cuando se creó la cuenta; si el correo no
salió, hay que reenviarlo (no basta con esperar):

```bash
aws cognito-idp admin-create-user --user-pool-id us-east-1_exuhIKYQ8 \
  --username persona@populicom.com --message-action RESEND \
  --desired-delivery-mediums EMAIL
```

Solo funciona en `FORCE_CHANGE_PASSWORD`. Si ya está `CONFIRMED`, la persona
debe usar "olvidé mi contraseña" en `/sign-in`.

### Verificar entrega sin acceso al buzón

No hay configuration set con event destination, pero las métricas de cuenta
sirven de prueba objetiva:

```bash
aws cloudwatch get-metric-statistics --namespace AWS/SES \
  --metric-name Delivery --start-time "$(date -u -v-3H +%Y-%m-%dT%H:%M:%S)" \
  --end-time "$(date -u +%Y-%m-%dT%H:%M:%S)" --period 10800 --statistics Sum
```
`Send` vs `Delivery` vs `Bounce`/`Reject`. `Delivery` = el MTA destino aceptó
(no distingue bandeja de entrada de spam).

---

## Notas de seguridad

- `.env` contiene secretos sensibles (BRANDWATCH_PASSWORD, AWS keys,
  GitHub token). Cuando `source` el `.env`, hazlo en la misma línea y no
  imprimas las variables.
- Nunca pushees el `.env` ni archivos derivados de él.
- Si tocas `report_configs.recipients`, recuerda que el self-heal del
  lambda añade `lquinones@` y `grosado@` cada hora si faltan — para
  removerlos definitivamente, hay que cambiar la lógica del self-heal o
  desactivar la fila (`is_active=false`).
