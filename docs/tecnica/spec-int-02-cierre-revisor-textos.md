# Spec · INT-02, cierre del revisor automático de textos

Versión 0.2 · 30-nov-2026 · P1 y P2 implementados en la rama `claude/int-02-cierre-revisor`, sin commit ni despliegue. El estado y lo que cambió respecto al diseño están en la sección 8.

Fuentes del corte: proyecto ECHO en Asana (89 tareas, leído el 30-nov), `~/Downloads/Backlog Echo.xlsx` (guardado el 30-nov a las 10:28), `origin/main` en 0566bb7 y consultas de solo lectura a producción el 30-nov.

## 1. Por qué este ítem

Estado del backlog al 30-nov: 6 ítems cerrados (ING-01, INT-01, COR-02, COR-04, OPS-04 y DAT-02). DAT-03 está al 90 % y solo espera una revisión el 7-dic.

De los P0 quedan cuatro abiertos:

| Ítem | Estado | Qué lo frena |
|---|---|---|
| **INT-02** · Revisor automático de textos | En curso, 85 %, venció el 27-nov | Nada externo salvo quién revisa la muestra |
| PRD-02 · Pruebas con casos reales de DF | En curso, 30 %, vence hoy | Archivo de los 54 eventos (Willie) y comunicadores para la lectura a ciegas |
| PRD-03 · Validar con clientes | Sin iniciar | Fechas con los clientes (Armando y Carla) |
| DAT-01 · X, TikTok y YouTube en DF | Por decidir | Una decisión, no trabajo |

INT-02 es el único P0 que se puede terminar con trabajo nuestro. Además, la muestra revisada por una persona que pide INT-02 es la misma evidencia que le falta a PRD-02 («los jueces automáticos no se han validado con personas»): se hace una vez y sirve a los dos.

Fuera de la hoja, en Asana hay un pedido de Carla sin responder desde el 28-nov en «Conectar TMO a BW» (venció el 24-nov). No es parte de este spec, pero necesita respuesta: depende del cupo de Brandwatch (5 de 5 monitores, PLT-01).

## 2. Dónde está INT-02 hoy

Criterios de aceptación y su estado medido el 30-nov:

| # | Criterio | Estado | Evidencia |
|---|---|---|---|
| 1 | Ningún correo enviado contiene una afirmación de dirección que contradiga sus cifras | Cumple desde el 5-nov | 89 correos programados archivados (74 Diarios, 15 Semanales), 0 contradicciones |
| 2 | Tasa de defectos por debajo de 10 % en una muestra revisada | **Sin medir** | No hay muestra ni revisor |
| 3 | Cada corrección queda archivada con el antes y el después | Cumple | 0 correcciones sin archivo en los 89 |
| 4 | Las palabras vetadas no aparecen en ningún envío | Cumple | 0 en los 89 |

De los tres pendientes que anota la hoja:

1. **Revisión humana de 30 correos.** Sigue pendiente. Es lo único que impide medir el criterio 2.
2. **El titular que contradice el párrafo no tiene chequeo por código.** Sigue pendiente. Ver 2.1.
3. **Confirmar que el signo doble ya no aparece.** Hecho hoy: en los 25 correos enviados del 24 al 30-nov (21 Diarios y 4 Semanales) hay 0 signos dobles y 0 defectos de criterio (`scripts/int-02-enviados-check.ts --from=2026-11-24 --to=2026-11-30`). Antes del arreglo salía en 15 Diarios.

### 2.1 Lo que muestran los 89 correos archivados

- El revisor por modelo marcó en promedio 6.1 defectos por borrador y el corrector corrió en los 89 correos. Ninguno salió degradado. Una composición tarda 98 segundos en promedio.
- **El titular cambió entre el borrador del redactor y el texto enviado en 50 de 89 correos (56 %).** El revisor por modelo solo mira el primer borrador. El titular que escribe el corrector sale sin que nadie lo revise, salvo el chequeo por código de cifras, palabras vetadas y largo. Ese es el hueco real del pendiente 2.
- El revisor por modelo marcó el titular 22 veces: 11 por tono o intención atribuida (no las leí una por una) y 11 por contradicción, falta de respaldo, cifra u otros. De estas últimas, cinco eran un defecto de fondo, y cuatro de las cinco son del mismo tipo: una afirmación de ausencia, exclusividad o superlativo que los datos no respaldan.

| Día | Agencia | Titular del redactor | Problema |
|---|---|---|---|
| 9-nov | DDEC | «…fue de reacciones tardías a publicaciones anteriores, no de noticias nuevas» | Sí hubo publicaciones nuevas ese día |
| 20-nov | DDEC (Semanal) | «…la inversión de AbbVie concentró la cobertura de la semana» | No era el tema con más menciones |
| 27-nov | DDEC | «…cerró la semana más tranquila del mes» | No hay datos de las otras semanas |
| 28-nov | DDEC | «…sin generar reacciones visibles el viernes» | Hubo una nota crítica y un comentario negativo |
| 14-nov | DDEC | «…cuatro medios lo cubrieron el viernes» | Eran cinco |

Las cinco se corrigieron antes de enviar, pero solo porque el modelo las vio. Ninguna regla por código las habría detenido.

- De los 43 defectos de tipo «contradicción» que marcó el modelo, la mayoría son objeciones a frases de nivel que están bien escritas (por ejemplo, objeta «por debajo del umbral de 30 %» cuando el nivel está en 27 %). No son contradicciones. Cada una hace correr al corrector y este reescribe texto que estaba bien. Queda anotado como seguimiento (sección 7); no es criterio de INT-02.

## 3. Objetivo

Cerrar INT-02 al 100 %:

- El titular que se envía pasa siempre por un chequeo por código, lo haya escrito el redactor o el corrector.
- La tasa de defectos queda medida por una persona sobre 30 correos reales, y está por debajo de 10 %.
- La comprobación sobre lo enviado sigue en cero hasta el día del cierre.

Fecha objetivo: 4-dic para el código y la hoja entregada; el cierre depende de cuándo termine la persona que revisa.

## 4. Paquetes de trabajo

### P1 · Chequeo por código del titular que se envía

Archivo nuevo `packages/shared/src/composer/headline-check.ts`, con su prueba. Función pura `headlineDefects(headline, pkg, body)` que devuelve defectos con el mismo tipo `CodeDefect` del resto del motor.

Reglas:

| Regla | Tipo | Qué marca | Cuándo no marca | Gravedad |
|---|---|---|---|---|
| R1 ausencia | `titular_ausencia_sin_respaldo` | «sin críticas», «sin reacciones», «no hubo», «ningún», «nadie», «no de noticias nuevas», «sin generar…» | Cuando el hecho que lo respalda existe y vale cero (`day_neg`, `day_total`, `week_neg` según lo que niegue) | Dura |
| R2 exclusividad y superlativo | `titular_superlativo_sin_respaldo` | «la única», «solo se habló de», «concentró la cobertura», «dominó», «el más… del mes/año», «récord», «la semana más…» | Nunca: el paquete de hechos no trae series para respaldarlo | Dura |
| R3 dirección | `titular_direccion_contra_cifra` | Un verbo de dirección aplicado al volumen, las menciones o la negatividad cuyo sentido es contrario al signo del hecho del periodo (`day_delta_pct` o `week_total_delta_pct`; para negatividad, `week_neg_delta_*`) | Cuando el sentido coincide. Si el hecho no existe (base menor de 30), marca: no hay base para decir que sube o baja | Dura |
| R4 ancla | `titular_sin_ancla` | Un nombre propio del titular (persona, medio, entidad; no la agencia) que no aparece en el párrafo, las viñetas ni los insights | — | Aviso |

R3 reutiliza `DIRECTION_RE` y `SUBJECT_RE` de `interpretation.ts` y `statedDirection` de `lint.ts`; hay que exportarlos, no copiarlos. Los nombres entre comillas latinas se excluyen igual que hoy («aumento salarial» en el nombre de un asunto fue el falso positivo del 23-nov).

La frase de calma con nivel sostenido en el titular ya está cubierta por `enforceLevelRules` y no se toca.

Integración en `compose.ts`:

1. **Primer borrador.** `headlineDefects` se suma a `codeProbs`, para que el corrector reciba el defecto con su explicación. Se añade una línea por tipo en la ayuda del corrector (`LEVEL_DEFECT_HELP` o un bloque hermano).
2. **Titular elegido, después del corrector y de `enforceLevelRules`.** Si tiene un defecto duro de R1 a R3:
   - se usa el titular del redactor si este pasa las cuatro reglas, pasa `codeLint` y el largo, y el revisor por modelo no lo marcó;
   - si no, el titular determinista (`deterministicHeadline`), que ya existe.
   - Queda en `safetyNetLog` con `action: 'titular_revertido'` o `'titular_reemplazado'`, el antes en `text`, el después en `after` y las razones.
3. **R4** solo deja un `aviso` en el registro. No cambia el titular. Se revisa a los 7 días: si no tiene falsos positivos, se decide si pasa a dura.

Como `safetyNet` trabaja sobre el texto ya rellenado y `enforceLevelRules` sobre marcadores, el paso 2 va entre los dos, sobre el titular rellenado (el titular no lleva marcadores de variación).

`scripts/lib/int-02-enviados.ts`: `judgeSent` añade `headline: string[]` con los defectos duros de R1 a R3 sobre el titular enviado, y cuenta contra `ok`. El script lo imprime como «titular sin respaldo».

Versiones: `COMPOSER_VERSION` a `composer-1.2.0` (cabe en varchar(24)); `COMPOSER_PROMPT_VERSION` a `v1.4` por la ayuda del corrector.

**Prueba retroactiva antes de desplegar.** Script de solo lectura `scripts/int-02-titulares-backtest.ts`: lee de `report_send_log` los 89 correos (titular del redactor, del corrector y enviado, con sus hechos) y aplica las reglas.

Aceptación de P1:

- Las cuatro filas de la tabla de 2.1 que son ausencia, exclusividad o superlativo (9, 20, 27 y 28-nov) se marcan en el titular del redactor. La del 14-nov («cuatro medios») es un conteo a ojo: se añade «N medios» con número en letras a la regla de cuantificadores existente solo si el backtest no trae falsos positivos; si los trae, queda fuera y se anota.
- En los 89 titulares enviados, cada marca dura se revisa a mano. Como máximo un falso positivo; si hay más, se ajusta la lista y se repite.
- Pruebas unitarias con los textos reales de la tabla y con los falsos positivos conocidos («aumento salarial», «bajo», «mejora salarial», «cede terrenos»).
- `dryRun` del Diario y del Semanal de las tres agencias sobre el lambda desplegado: sin errores y con el registro bien formado.
- 7 días de envíos con `int-02-enviados-check.ts` en cero, incluida la línea nueva.

Despliegue: `eco-weekly-report` por esbuild y `update-function-code`. Antes, bajar el bundle vivo (modificado el 23-nov 17:17Z) y compararlo con 22a310d; si coincide, el rollback es recompilar desde ese commit. Se despliega con tu visto bueno.

### P2 · Muestra para revisión humana

Script de solo lectura `scripts/int-02-muestra-revision.ts` que arma un `.xlsx` y una carpeta de HTML.

**Qué entra.** 30 correos programados y enviados después del último cambio del motor (23-nov 17:17Z), que es lo que hoy recibe el cliente: los 27 Diarios del 24-nov al 2-dic (9 por agencia) y los 3 Semanales del 27-nov (uno por agencia; el de DDEC salió dos veces ese día, se toma uno). La hoja se puede generar el 2-dic después de las 6 AM. Si P1 se despliega antes, no cambia la población: P1 solo toca el titular en casos raros y queda anotado en la fila.

**Formato.** Una fila por bloque de texto (titular, párrafo, cada viñeta, cada insight, cada punto de comparación). Columnas:

- las que trae: correo (número, sin agencia ni fecha en el nombre de archivo), bloque, texto enviado;
- las que llena quien revisa: ¿tiene defecto? (sí / no), tipo (lista fija: dice que sube o baja contra los datos · cifra errada · atribuye a quien no lo dijo · fecha o día mal · exagera o dramatiza · dice que algo no pasó o fue lo único sin respaldo · se contradice con otro bloque · no se entiende · otro), comentario.

Junto a la hoja, un HTML por correo con el texto tal como se envió y, debajo, la evidencia que tuvo el motor: los hechos con sus cifras y las muestras citadas con autor y fecha. El HTML se arma desde `composition.final`, `facts` y `samples` del archivo (el HTML enviado no se guarda). La hoja no muestra qué corrigió el motor ni qué marcó el revisor por modelo: quien revisa lee a ciegas.

Una pestaña de instrucciones de media página, en lenguaje natural, con dos ejemplos resueltos.

**Cómo se mide.**

- Tasa de defectos = bloques con defecto / bloques revisados. Es la medida comparable con el 34 % → 10 % del laboratorio.
- Se informa también: correos con al menos un defecto, y defectos por tipo y por agencia.
- Si revisan dos personas (ver decisión D1), 10 correos se solapan y se informa en cuántos bloques coinciden.

Script `scripts/int-02-muestra-resultado.ts`: lee la hoja llena y escribe el informe.

**Si la tasa da 10 % o más.** Se toman los dos tipos de defecto más frecuentes, se hace una ronda de ajuste (regla por código si se puede medir, prompt si no), se despliega y se revisa una muestra nueva de 15 correos. Máximo dos rondas antes de volver a hablar del criterio.

**Para PRD-02, mismo material.** El script corre además el juez automático (`VERDICT_SCHEMA`, el del arnés) sobre los mismos 30 correos y guarda su veredicto aparte. Con la hoja llena se compara juez contra persona, bloque por bloque. Eso cierra el pendiente «los jueces automáticos no se han validado con personas» de PRD-02 sin pedirle más tiempo a nadie. Costo: 30 llamadas a Sonnet.

Aceptación de P2: hoja y carpeta entregadas; hoja llena; informe con la tasa; comparación juez contra persona.

### P3 · Cierre

1. Correr `int-02-enviados-check.ts` desde el 5-nov hasta el día del cierre y guardar la salida.
2. Informe de cierre de una página en `docs/tecnica/int-02-informe-cierre.md`: los cuatro criterios con su evidencia.
3. `Backlog Echo.xlsx`: respaldo, Excel cerrado, y actualizar Estado, % de avance, «Qué ya está», «Qué falta» y «Evidencia» de INT-02. En PRD-02, anotar la validación del juez.
4. Asana: actualizar la descripción, marcar completada, mover a DONE y comentar con mención a Carla, en lenguaje natural.
5. PR con P1, P2 y el informe. Mergear a `main` despliega la web: se hace con tu visto bueno.

## 5. Decisiones que necesito

- **D1. Quién revisa la muestra.** Recomiendo a Carla: escribió las reglas de «La lectura del periodo» y lleva el seguimiento del backlog. Son unos 300 bloques, entre dos y tres horas. Si Willie puede revisar 10 de los 30, tenemos además una medida de acuerdo entre personas. Sin esta decisión INT-02 no pasa de 95 %.
- **D2. Cómo se cuenta la tasa.** Propongo por bloque (sección 4, P2). La alternativa es por correo, que es más exigente: un correo con un solo bloque malo cuenta entero. Con la medida por correo es probable que no baje de 10 %.
- **D3. Qué hace el motor con un titular que no pasa.** Propongo volver al del redactor si está limpio y, si no, al determinista (más seco, pero cierto). La alternativa es una segunda vuelta del corrector solo para el titular: mejor texto, unos 20 segundos más por correo y otra salida sin revisar.
- **D4. «La lectura del periodo».** Las reglas de Carla (titular de hasta 15 palabras, resumen de 3 oraciones, cifras con su base) son para el texto del Overview, que escribe `eco-ai-tasks` con el motor anterior (vivo del 8-oct). Aplicarlas pide llevar primero el motor nuevo a la web. Propongo dejarlo fuera de INT-02 y abrirlo como ítem propio (sección 7). La tarea de Carla en Asana ya está marcada como completada, pero nada de eso está en producción.

## 6. Orden

| Cuándo | Qué | Depende de |
|---|---|---|
| 1-dic | P1: reglas, pruebas y backtest sobre los 89 | — |
| 1-dic | Decisiones D1 a D3 | Tú |
| 2-dic | P2: generar la hoja con los 30 correos y entregarla; correr el juez automático | D1, D2 |
| 2-dic | P1: comparar bundle, desplegar, `dryRun` de los 6 correos | Tu visto bueno |
| 2 al 8-dic | Revisión humana | Quien revise |
| 3 al 9-dic | 7 días de comprobación diaria en cero | Despliegue de P1 |
| Al recibir la hoja | Informe de la tasa; ronda de ajuste si da 10 % o más | — |
| 9-dic, o antes si decides cerrar con seguimiento | P3: cierre | Todo lo anterior |

## 7. Lo que queda fuera y sigue después

- **Revisor por modelo demasiado estricto con las frases de nivel.** Hace correr al corrector en el 100 % de los correos. Ajustar su tarea bajaría reescrituras y tiempo. Medir primero con la muestra humana: si las personas tampoco ven defecto en esos bloques, se ajusta.
- **Motor nuevo en la web y reglas de «La lectura del periodo»** (D4).
- **PRD-02:** T0 formal con el texto del 24-oct (se puede hacer ya con `asOf`), T1 cuando llegue el archivo de los 54 eventos, T2 con los comunicadores que Carla coordina para el 11-dic. Es el siguiente ítem después de este.
- **DAT-01:** sigue esperando una decisión; lleva dos semanas vencido y es P0.
- **«Conectar TMO a BW»:** responder a Carla en Asana.

## 8. Estado de la implementación (30-nov)

### Hecho

**P1 · Chequeo del titular.** `packages/shared/src/composer/headline-check.ts` con su prueba (18 casos sobre titulares reales). Integrado en `compose.ts`, en el re-relleno del lambda (`daily-composer.ts`) y en el juez de enviados (`scripts/lib/int-02-enviados.ts`). Motor en `composer-1.2.0`, prompts en `v1.4`.

Prueba retroactiva sobre los 89 correos (`scripts/int-02-titulares-backtest.ts`):

| Titular | Con marca dura |
|---|---|
| Del redactor | 7 de 89 |
| Del corrector | 3 |
| Enviado | 3 |

Los tres enviados, revisados contra las menciones del día:

| Día | Agencia | Titular enviado | Lo que muestran las menciones |
|---|---|---|---|
| 9-nov | DF | «…sin nuevos desarrollos» | Teleonce publicó ese día cómo Familia evalúa las transacciones de ATH Móvil |
| 23-nov | Gobernadora | «…sin noticias nuevas» | Ese día se anunciaron $143.9 millones de FEMA |
| 9-nov | Gobernadora | «…dos críticas puntuales sin eco» | No hay dato de reacciones; es el caso dudoso |

Dos defectos reales y uno dudoso: dentro del máximo de un falso positivo. Ninguno de los tres lo había marcado el revisor por modelo.

Corrida de punta a punta en local, sin enviar (`scripts/int-01-preview-daily.ts ddecpr 2026-11-27`): el redactor volvió a escribir «sin generar reacciones visibles», el código lo marcó, el corrector recibió la explicación y lo cambió por «…; un artículo cuestionó prioridades de desarrollo». Registro bien formado, sin residuales.

**P2 · Muestra.** `scripts/int-02-muestra-revision.ts` (hoja de Excel, una página por correo y, con `--juez`, el veredicto del juez automático), `scripts/int-02-muestra-xlsx.py` (escribe la hoja con openpyxl) y `scripts/int-02-muestra-resultado.ts` (informe con la tasa y la comparación juez contra persona). Probado con 6 correos reales y una hoja llena de prueba. La muestra definitiva se genera el 2-dic después de las 6 AM.

Pruebas: 50 del motor, 640 de la web y 327 de infra en verde. Siguen fallando las que ya fallaban en `main` y no tocan este cambio (4 suites del asesor, por archivos generados que no están en el worktree, y `workers-stack`). El bundle de `eco-weekly-report` compila.

### Lo que cambió respecto al diseño

1. **«Concentra» y «domina» quedaron como aviso, no como regla dura.** Las seis veces que salen en un titular enviado, la afirmación se sostiene con las menciones del día. Como dura habría reemplazado seis titulares correctos. El titular del 20-nov de la tabla de 2.1 («concentró la cobertura») queda por eso como aviso: tres de las cuatro filas se marcan como duras, no las cuatro.
2. **Los avisos del titular no hacen correr al corrector.** Solo los defectos duros van a `codeProbs`. Los avisos (dominio y ancla) se anotan sobre el titular enviado.
3. **R3 compara con la variación absoluta, no con el porcentaje.** El porcentaje falta cuando la base previa es menor de 30, pero el signo de la diferencia sí es un hecho. Marca solo si el sentido es contrario, si la variación es cero o si no hay periodo previo.
4. **«El día con menos menciones» se comprueba contra la serie de 7 días** en vez de marcarse siempre.
5. **«N medios» en letras quedó fuera.** Sin una regla de cuantificadores por código donde añadirlo, habría sido un chequeo nuevo con falsos positivos previsibles («dos críticas», «tres municipios»). Sigue a cargo del revisor por modelo.
6. **El juez de enviados cuenta el titular solo desde el motor 1.2.0.** En correos anteriores lo informa aparte, porque la regla no existía cuando se enviaron.
7. **El chequeo del titular corre después de la red de seguridad**, no entre esta y la red de nivel: así también revisa un titular que la red haya tocado.

### Falta

| Qué | Depende de |
|---|---|
| Commit, PR y despliegue de `eco-weekly-report` (comparar antes el bundle vivo con 22a310d) | Tu visto bueno |
| `dryRun` de los 6 correos sobre el lambda desplegado | Despliegue |
| Generar la muestra definitiva y correr el juez (30 llamadas a Sonnet) | 2-dic |
| Revisión humana | D1 |
| 7 días de comprobación diaria en cero, informe de cierre, hoja y Asana | Lo anterior |


## 9. Segunda vuelta: muestra revisada y reglas del cuerpo (1-dic)

**Despliegue.** PR #195. `eco-weekly-report` corre el motor 1.2.0 desde el 1-dic 00:10Z; el bundle anterior era idéntico a 22a310d. Seis `dryRun` en el lambda, sin degradados ni residuales.

**D1 resuelta: la muestra la revisan agentes.** No es una revisión humana: los revisores son modelos y pueden compartir puntos ciegos con el redactor.

**Primera medición (motor 1.1.0).** 24 correos (21 Diarios del 24 al 30-nov y 3 Semanales del 27-nov), 276 bloques. Dos pasadas independientes a ciegas y cotejo de los 48 bloques marcados.

| Medida | Bloques | Tasa |
|---|---|---|
| Coinciden las dos pasadas | 24 | 8,7 % |
| Confirmados tras el cotejo | 34 | 12,3 % |
| Confirmados más dudosos | 42 | 15,2 % |

El criterio (menos de 10 %) no se cumple. Titulares con defecto: 0 de 24. Acuerdo entre pasadas: 91,3 %. El juez automático vio 11 de los 34 confirmados.

**Reglas nuevas del cuerpo (motor 1.3.0, prompts v1.5), `body-check.ts`.** Trabajan sobre el borrador con marcadores; las tres son duras: van al corrector y, si sobreviven, el código quita la oración.

| Regla | Qué marca | Casos en 89 correos |
|---|---|---|
| `asunto_sin_nombre` | Un bloque cita `{{issue_N_*}}` y no comparte ninguna palabra con el nombre del asunto | 5 |
| `dominio_sin_respaldo` | «La mayor parte / la mayoría / el mayor volumen» de la negatividad o de las positivas sin una cifra del bloque que pase de la mitad | 5 |
| `marcador_como_monto` | Un conteo usado como dinero («{{issue_3_week}} mil dólares») | 1 |

Prueba retroactiva: `scripts/int-02-cuerpo-backtest.ts`. Los 11 casos son defectos reales; la primera versión de `asunto_sin_nombre` pedía dos palabras del nombre y marcaba 12 paráfrasis legítimas («el anuncio de AbbVie»), por eso quedó en una.

**Lo que estas reglas no arreglan.**

- El nombre del asunto puede estar viejo. «Demanda gobierno a NFE gas natural» traía las menciones del fallo sobre LUMA y «Confianza gobernadora en Suzanne Roig», las de la pugna con Rivera Schatz. La regla evita que el correo pegue esas cifras a otro hecho, pero el nombre se corrige en las narrativas, no aquí.
- Citas y fechas atribuidas al medio equivocado (14 de los 34 defectos). Necesitan cotejar el texto con las muestras, no con los hechos.

**Falta.** Desplegar 1.3.0, medir los Diarios del 1 y 2-dic y repetir la muestra sobre correos del motor nuevo.

## 10. Tercera vuelta: verificador final (2-dic)

**Segunda medición (motor 1.3.0).** Los 6 Diarios del 1 y 2-dic, 65 bloques, dos pasadas de agentes y cotejo: 12 bloques con defecto, 18,5 %. No bajó. Ninguno de los 12 era de los que ve el código: cita o encuadre atribuido a quien no lo dijo (6), «se limitó a / la única / sin menciones» (3), fecha de la nota tomada por la del hecho (1), una persona contada como dos (1) y la cifra de un asunto en otra oración del mismo bloque (1).

**Causa.** El QA por modelo revisa el primer borrador. Lo que escribe el corrector sale sin que nadie lo coteje contra las menciones.

**Diseño.** Un rol nuevo, `verifier`, al final de `compose` (después de la red de seguridad y del chequeo del titular):

1. Recibe el texto ya rellenado, por bloques (`B1`, `B2`…), con los hechos y las muestras.
2. Devuelve la oración exacta que la evidencia contradice, con tipo, motivo y la cita que la desmiente.
3. El código quita esa oración (`applyVerifierFindings`). No reescribe.
4. Nunca bloquea: si la llamada falla, el correo sale como estaba y el fallo queda en `composition.errors`.

No toca el titular (0 defectos en 30) ni la oración de nivel que añade el código. Lo que señaló queda en `composition.verifier` y cada oración quitada, en `safetyNetLog` con tipo `verificador`. El relleno de una composición guardada vuelve a aplicar los mismos hallazgos.

**Modelo.** Medido sobre los 30 correos ya revisados (341 bloques, 46 defectos confirmados), con `scripts/int-02-verificador-backtest.ts`:

| Modelo | Detecta de 46 | Bloques marcados de más | Segundos por correo |
|---|---|---|---|
| Opus 5.5 | 39 (85 %) | 16 | 17 |
| Sonnet 5.5 | 28 (61 %) | 8 | 12 |
| Sonnet 4.6 | 27 (59 %) | 87 | 16 |

Queda Opus 5.5. De los bloques que marcó de más en la primera corrida, casi todos eran defectos reales que la revisión no había visto (PAC-TECH presentado como AbbVie, «varios» con dos comentarios, la encuesta de «votantes PNP» que era de votantes de la gobernadora): la tasa real era mayor que la medida.

**Costo en texto.** En los 30 correos quita 66 oraciones (mediana 2 por correo, máximo 6) y retira enteros 30 de 281 ítems. Ningún párrafo queda vacío.

**Cliente de Bedrock.** Opus 5.5 y Sonnet 5.5 devuelven 400 con `tool_choice` forzado y con `temperature`. `invokeClaudeWithTool` usa con ellos `tool_choice: auto` y pide la herramienta en el prompt (`rejectsForcedToolChoice`). Los demás modelos no cambian.

**También en esta vuelta.** `asunto_sin_nombre` mira la oración: la cifra de un asunto tiene que ir en una oración que lo nombre o después de una que lo nombró.

**Motor 1.4.0, prompts v1.6.** Pruebas: 67 del motor, 640 de la web, 327 de infra. De punta a punta en local (Gobernadora 30-nov y DDEC 1-dic): el verificador tardó 15 s y quitó dos oraciones en cada uno.

**Lo que no se sabe todavía.** La tasa con el verificador en producción. La medición de arriba es sobre texto ya enviado; hay que repetir la muestra con correos del motor 1.4.0.
