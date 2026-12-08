# Spec · Cuatro pendientes de la reunión (8-dic-2026)

Versión 0.4 · 8-dic-2026 · Con las decisiones del 8-dic (sección 7). Implementado en la rama, sin desplegar: C1 (gabinete para el cliente) y C4 (temas que vuelven). Lo demás sigue pendiente.

Cubre los cuatro pendientes a nombre de Alejandro: alertas y datos, dashboard de gobierno, documento técnico y apoyo técnico. Vale para ECO (este repo) y, donde se indica, para BrandIQ.

**Fuentes.** Proyecto ECHO en Asana (leído el 8-dic), `main` de los dos repos y lectura del código. **No hubo consulta a producción**: la sesión donde se escribió no tiene credenciales de AWS válidas ni acceso a Notion. Todo lo que aquí se afirma sobre el comportamiento sale del código; lo que hay que medir en producción está marcado como «por medir» y es el primer paso de cada paquete.

## 0. Estado al cierre del 8-dic

| Paquete | Estado |
|---|---|
| A1, A2 · backtest y etiquetado | Hecho en los dos productos (`backtest-alertas-eco-2026-12.md`; en BrandIQ, `docs/backtest-alertas-2026-12.md`). Falta la revisión de Alejandro de las etiquetas. |
| A3 · umbral sugerido | **No se construyó.** La regla `max(0.40, p90)` sale peor que 0.40 con las etiquetas (en DF perdería 7 de 13 avisos merecidos). Queda una decisión: alargar la espera del reaviso dentro de un episodio abierto y revisar `severity_min`. |
| A4 · reglas por mención relativas | Sin objeto en ECO: no existe ninguna regla por mención. |
| A5 · BrandIQ | Revisión hecha. En producción: piso del umbral (0.25) y banda del aviso según su regla. Quedan por decidir los cambios que mueven cuándo se avisa. |
| B2 · auditoría | Hecha (`auditoria-30-90-eco-2026-12.md`; BrandIQ, `docs/auditoria-30-90-2026-12.md`). |
| B3, B4 · arreglos y rótulos | En producción en los dos productos (ECO: PR 203 y `eco-ai-tasks`). |
| C1, C4 | En producción (PR 201 y `eco-narrative-cluster`). El linaje aún no se pinta. |
| C2, C3 · lente ciudadano | En producción (PR 202). Las categorías viven en código, no en una tabla. |
| C5 · prueba con una cuenta de cliente | Pendiente: ningún usuario del cliente tiene hoy Gobernadora y otra agencia. |
| D1 · Notion | Bloqueado: el espacio alcanzó el límite de bloques de su plan. El texto está en `notion-registro-de-cambios-2026-12-08.md`. |
| D3 · revisión quincenal | Tarea creada en Asana para el 22-dic; la repetición hay que fijarla a mano. |
| E · RACI y onboarding | Propuesto; espera aprobación, horario y guardia. |

## 1. Estado al 8-dic

| Pendiente | Tarea en Asana | Hecho | Falta |
|---|---|---|---|
| Alertas: sensibilidad por cuenta | No existe | Pantalla de Alertas (COR-04) y correo de crisis por episodio (COR-02) en producción. BrandIQ calibra por marca las etiquetas de riesgo y salud. | El umbral que dispara el aviso es 0.40 fijo en los dos productos. |
| Datos: 30 contra 90 días | No existe | Auditorías anteriores (ECO ago-2026, BrandIQ nov-2026) cerraron parte de las diferencias. | Nadie anotó el caso que se vio. Hay diez causas posibles en el código (sección 3). |
| Dashboard de gobierno | DSH-01 (40 %) | Tres pantallas ejecutivas reales (`/exec/tabla`, `sala`, `radar`) solo para personal de Populicom. Maqueta estática con pestañas «Tablero de Mando» y «Gabinete». | Acceso para el cliente, error 404 al recargar, lente ciudadano y temas que vuelven. |
| Documento técnico en Notion | «Update Notion doc», vencida el 4-dic | Nada | Actualización desde el 4-nov y cadencia quincenal. |
| RACI y onboarding del apoyo | «RACI Chart», vencida el 2-dic, vacía | Nada | Todo. |

## 2. Paquete A · Sensibilidad de las alertas por cuenta

### Qué hay hoy

- **El disparo es el mismo número para todos.** La regla de crisis nace con `crisis_min 0.40`, `severity_min 0.50` y 12 h de espera, igual para cada agencia (ECO) y cada marca (BrandIQ). Se puede cambiar a mano en la pantalla de Alertas, pero nada sugiere un valor.
- **ECO ya normaliza parte del índice contra la propia agencia** (fórmula V5.3, `packages/shared/src/metrics.ts`): la severidad es mitad absoluta y mitad relativa a lo usual de la agencia, y la velocidad es relativa a sus 30 días anteriores. Siguen siendo absolutos el término de confianza (`log10(total)/2`, que amortigua a las agencias de poco volumen) y las bandas 0.25 / 0.40 / 0.60.
- **BrandIQ calibra por marca solo la palabra, no el aviso.** `scripts/calibrar-riesgo.ts` saca p75 y p90 de ventanas de 30 días y con eso se rotulan «Elevado» y «Alerta» en el tablero. El evaluador diario sigue en 0.40, a propósito: los valores diarios tienen picos que las ventanas de 30 días no tienen. BrandIQ usa además la fórmula V4 y no tiene episodios (reavisa tras cada espera y nunca manda cierre).
- **Las reglas por mención usan números absolutos.** `volume_spike` (5 menciones en 60 min) y el mínimo de `negative_sentiment` se comportan muy distinto en una cuenta de 1,100 menciones por semana y en una de 600.

### Qué se hace

- **A1. Backtest por cuenta (solo lectura).** Un script por repo que, para cada cuenta activa y los últimos 150 días:
  1. lee los valores diarios de `daily_metric_snapshots` (`crisis_risk_score`, `crisis_severity`, `total_mentions`, `negative_count`);
  2. simula el evaluador con su espera y, en ECO, con los episodios, para una rejilla de umbrales (0.30 a 0.60);
  3. cruza con `alert_history` y `crisis_episodes` lo que de verdad se envió;
  4. entrega por cuenta: p50, p75, p90 y p95 del valor diario, avisos que habría habido con cada umbral, días seguidos sobre el umbral y la lista de días que dispararon.
- **A2. Etiquetado.** La lista de días de A1 se etiqueta «merecía aviso / no» con la regla de la sección 7; lo hace el agente y lo revisa Alejandro. Sin esa etiqueta el backtest solo dice cuántos avisos, no si sobran o faltan. Se anotan también los días que se recuerdan como crisis y no avisaron.
- **A3. Umbral sugerido por cuenta.** Regla propuesta: `max(0.40, p90 del valor diario)`, con tope en 0.55; «Crisis» (0.60) queda fijo para todos. Nunca baja de 0.40 sin una decisión escrita. Se guarda en la regla de la cuenta con la fecha y la muestra con que se calculó, y la pantalla de Alertas lo enseña junto al valor actual («sugerido 0.46, calculado el 8-dic sobre 150 días»). No se aplica solo: lo acepta una persona.
- **A4. Reglas por mención, relativas.** `volume_spike` pasa a expresarse como múltiplo de lo usual de la cuenta en esa franja, con un piso absoluto. Se decide tras ver en A1 cuántas veces disparó cada regla por cuenta.
- **A5. BrandIQ.** Mismo backtest y misma regla. Portar los episodios de ECO (reaviso con contexto y cierre) queda para después de calibrar (sección 7); portar la fórmula V5 queda fuera de este paquete.
- **A6. Recalibración.** Se repite cada trimestre y al dar de alta una cuenta, cuando tenga 60 días de datos. Entra en el RACI (sección 6).

### Aceptación

- Tabla por cuenta con avisos reales, avisos simulados por umbral y etiqueta humana de los días.
- Umbral sugerido visible en la pantalla de Alertas de las cuentas activas de los dos productos.
- Ningún umbral cambia en producción sin que alguien lo acepte en pantalla o por escrito.

## 3. Paquete B · Diferencias entre 30 y 90 días

Como no hay caso anotado, el paquete es una auditoría. La lectura del código da diez causas posibles, ordenadas de más a menos probable.

| # | Producto | Causa posible | Cómo se comprueba |
|---|---|---|---|
| 1 | ECO | El texto de 90 días lo escribe otro motor. El motor nuevo solo corre en ventanas de hasta 31 días; a 90 días entra el prompt anterior, con otra muestra. Además, según los docs el Overview en producción sigue con el código del 8-oct. | Leer `overview_period_insights` (versión del motor, modelo, fecha) para las dos ventanas y comparar el código desplegado de `eco-ai-tasks` con `main`. |
| 2 | ECO | El periodo anterior de 90 días cae antes del inicio de cobertura o del 20-abr-2026 y los cambios salen inflados. BrandIQ tiene esa guarda; ECO no. | Inicio de cobertura por agencia contra el inicio del periodo anterior de `3M`. |
| 3 | Ambos | El «nivel usual» contra el que se mide el riesgo es otro periodo según la ventana: a 30 días son los 30 anteriores; a 90, los días −120 a −91. | Calcular las dos ventanas y registrar la base usada, su largo, severidad y velocidad. |
| 4 | BrandIQ | Las bandas de riesgo y salud se calibraron con ventanas de 30 días y se aplican también a 90, que se mueven menos: la palabra cambia sin que cambie el dato. | Correr `calibrar-salud.ts` y `calibrar-riesgo.ts` con `--ventana 90` y comparar cortes. |
| 5 | ECO | Las pantallas no usan la misma ventana: el Overview incluye hoy, Sentimiento y Geografía cierran ayer, Menciones usa una ventana móvil sin medianoche de Puerto Rico y el lambda corta el día en UTC. Hay cuatro copias del mapa de periodos. | Pedir las rutas con `period=3M` y `30D` y comparar inicio, fin y totales. |
| 6 | ECO | El resumen ejecutivo calcula sin el filtro de universo que sí usan las tejas. | Contar con y sin filtro en las dos ventanas. |
| 7 | BrandIQ | La nube de términos lee solo las 600 menciones más recientes; a 90 días Popular tiene más. | Contar menciones a 90 días por marca. |
| 8 | Ambos | El texto guardado envejece más a 90 días: ECO lo regenera cuando entró un 5 % de menciones nuevas, que en 90 días son tres veces más; BrandIQ no lo comprueba. | Menciones ingeridas después de la fecha del texto guardado. |
| 9 | Ambos | Las narrativas se agrupan en ventanas de 21 días; a 90 días se ven historias partidas o sin cierre. | Narrativas por ventana y menciones sin historia. |
| 10 | ECO | La nube de términos compara contra otra referencia (90 días a 30D, 180 a 90D). Es por diseño; solo hay que rotularlo. | Leer `refDays` en `lib/terms/query.ts`. |

### Qué se hace

- **B1. Caso de trabajo.** DF en ECO y Banco Popular en BrandIQ, Overview a 30 y 90 días (sección 7).
- **B2. Auditoría con datos.** Un script de solo lectura por repo que, por cuenta y para 30 y 90 días, saque: ventana efectiva de cada pantalla, totales, neto, riesgo y salud con sus bases, fecha y motor del texto guardado, y cobertura del periodo anterior. Entrega una tabla «coincide / difiere por diseño / difiere por error».
- **B3. Arreglos.** Cada fila «por error» es un PR pequeño con su prueba. Los que ya se ven venir: guarda de periodo anterior en ECO (2), una sola función de ventana en ECO (5), universo en el resumen ejecutivo (6), tope de 600 en BrandIQ (7), calibración por largo de ventana o rótulo que lo diga (4).
- **B4. Lo que difiere por diseño se rotula.** Nota corta en la pantalla o en la ayuda: contra qué se compara cada ventana.

### Aceptación

- Tabla de B2 publicada, con el caso de trabajo explicado.
- Cero filas «por error» abiertas sin PR o sin decisión.
- Una prueba automática por arreglo.

## 4. Paquete C · Dashboard de gobierno (gabinete y lente ciudadano)

Solo ECO. Una vista con dos capas: arriba el gabinete, debajo lo que le preocupa a la gente.

### Qué hay hoy

- **Gabinete.** `/api/exec-overview` devuelve por agencia salud, neto, riesgo, polarización, posición y estado del dato, más un compuesto del gobierno y el historial de crisis. Lo usan tres pantallas reales. Solo entra quien tiene todas las agencias; un usuario del cliente con cinco agencias recibe 403.
- **Error al recargar.** `/exec/*` no tiene reescritura en `next.config.ts`: recargar o abrir un enlace directo da 404.
- **Maqueta.** `apps/web/public/exec-mockups/` es estática, con datos ilustrativos, y se sirve sin sesión. Trae la idea de «temas» que cruzan agencias; es lo más cercano a un enfoque ciudadano que existe.
- **Temas que cruzan agencias: no existen.** Los tópicos son por agencia y no comparten categorías. Una misma nota puede estar una vez por agencia, así que sumar agencias cuenta doble.
- **Lo que sí hay para el lente ciudadano:** tipo de voz (incluye «ciudadanía»), emociones, pertinencia y municipios por mención.
- **Temas que desaparecen y vuelven.** El agrupador marca cada narrativa como dormida (14 días sin menciones) o revivida, pero solo guarda el estado actual: no hay historial, ni fecha de regreso, ni cuántas veces volvió. Pasados 45 días no revive: nace una narrativa nueva sin vínculo con la anterior. Los huecos de una narrativa se pueden calcular hoy desde las fechas de sus menciones.

### Qué se hace

- **C1. Gabinete para el cliente** (cierra DSH-01). **Hecho en la rama el 8-dic, sin desplegar:** el acceso sale de `execScopeFor` en `apps/web/src/lib/agency.ts`, la página se llama «exec» (un usuario con lista de páginas restringida la necesita marcada) y la maqueta quedó detrás de sesión.
  - reescritura de `/exec/*` y prueba de recarga;
  - acceso por subconjunto: quien tiene varias agencias ve el gabinete de esas agencias. Hoy «todas» se representa como lista nula y tres rutas dependen de eso, así que el cambio va con pruebas de acceso cruzado;
  - el permiso de página se valida también en el servidor;
  - la maqueta pública se retira o pasa detrás de sesión.
- **C2. Categorías ciudadanas.** Una capa de 10 a 14 categorías comunes (agua y luz, salud, seguridad, educación, familia y niñez, empleo y economía, vivienda, transporte, permisos y trámites, corrupción y transparencia…) con un mapa escrito a mano de cada tópico de agencia a una categoría. Tabla `citizen_categories` y columna en `topics`; no se reclasifica ninguna mención.
- **C3. Lente ciudadano.** Bloque bajo el gabinete que responde «qué reclama la gente»:
  - categorías ordenadas por volumen de voz ciudadana, con su neto, emoción dominante y municipios;
  - por categoría, las agencias que toca;
  - conteo sin duplicar entre agencias (por id de recurso de la fuente);
  - nunca se nombra a particulares.
- **C4. Temas que vuelven.** **Hecho en la rama el 8-dic, sin desplegar.** La página de Narrativas calcula los regresos desde las fechas de las menciones (`returnsOf` en `apps/web/src/lib/narrative/overview.ts`: más de 14 días sin menciones y luego 3 o más en una semana), los lista («Volvieron en los últimos 30 días») y los marca en el mapa de 26 semanas; eso sale con la web y no necesita la tabla. El historial y el linaje los escribe `eco-narrative-cluster`, que crea la tabla al arrancar: empiezan a guardarse cuando se despliegue ese lambda. Falta: el resumen en el lente ciudadano (va con C3) y mostrar el linaje en pantalla cuando haya datos.
  - Tabla `narrative_status_events` (narrativa, estado anterior, estado nuevo, fecha): el agrupador la escribe en cada cambio. El historial anterior se reconstruye desde las fechas de las menciones.
  - Vínculo de linaje: una narrativa nueva con similitud alta a una dormida de más de 45 días guarda `revives_narrative_id`.
  - Visualización: carril por tema con sus tramos activos y los silencios a la vista, etiqueta «volvió tras N días» y contador de regresos. Entra en Narrativas y, resumida, en el lente ciudadano («temas que regresaron este mes»).
- **C5. Prueba con datos reales** de DDEC, DF y Gobernadora antes de enseñarlo. Con tres agencias activas el gabinete se ve corto; depende de PLT-01 para crecer.

### Orden

C1 primero (es lo pedido por la Gobernadora y es pequeño), luego C4 (no depende de C2) y después C2 y C3.

### Aceptación

- Un usuario del cliente con permiso entra al gabinete, recarga y no da error.
- El lente ciudadano muestra categorías con datos reales de las agencias activas, sin doble conteo (prueba automática).
- Una narrativa que volvió muestra cuándo se apagó, cuándo volvió y cuántas veces.

### Riesgos

- El mapa de tópicos a categorías es criterio editorial: lo propone el agente y lo revisa Alejandro.
- El regreso de un tema puede ser en realidad una narrativa nueva; por eso el linaje se muestra como «posible regreso» cuando viene por similitud.
- AAA y SGPR no reciben datos y DF depende en parte de exportes: el lente debe decir hasta cuándo hay datos de cada agencia.

## 5. Paquete D · Documento técnico-funcional

- **D1. Actualización del 8-dic.** Lo publicado desde el 4-nov, en lenguaje llano y por área:
  - **Ingesta (ING-01):** páginas de 500, cede cuando la cuota está alta, tiempo máximo por petición, alarma de ingesta callada en 15 min.
  - **Lectura (INT-01, INT-02):** asuntos abiertos y nivel sostenido en correos y Overview; revisor de textos por código y verificador final contra las menciones (motor 1.4.0).
  - **Correos:** crisis por episodio (reaviso con contexto y cierre), aviso por día ya cerrado, formato «Primera plana».
  - **Alertas (COR-04):** pantalla para todos los usuarios, todos los tipos de regla, espera por regla.
  - **Operación (OPS-04):** alarmas de los 12 procesos, métricas del día, agencia sin menciones, errores de la web.
  - **IA (AI-01):** conexión única con Claude.
  - **Seguridad:** verificación de la firma de sesión y reportes aislados por agencia.
  - **Datos:** nuevo Secretario del DDEC en búsqueda y tópico.
  - **BrandIQ:** T-Mobile como cuarta marca, Oriental como marca propia, competencia cruzada, riesgo y salud leídos contra la propia marca, pausa de recogida por marca.
- **D2. Dónde se escribe.** En Notion, como página «14. Registro de cambios» bajo «Documentación Técnica». Mientras el espacio esté en su límite de bloques, el texto queda en `docs/tecnica/` listo para pegar.
- **D3. Cadencia.** Cada dos lunes, empezando el 22-dic. Una tarea recurrente en Asana y una rutina fija: listar los PR mergeados en los dos repos desde la última revisión, agruparlos por área, redactar y actualizar. A partir del onboarding lo prepara Sebastián y lo aprueba Alejandro.

### Aceptación

- Documento de Notion con fecha de última revisión 8-dic y las nueve áreas de D1.
- Tarea recurrente creada, con dueño.

## 6. Paquete E · RACI y onboarding del apoyo técnico

Sebastián Hernández entra como apoyo técnico, por debajo de Alejandro, que es su director técnico y de producto. Ayuda con backlog y operación.

### RACI propuesto

R = hace · A = responde por el resultado · C = se le consulta · I = se le informa.

| Área | Alejandro | Sebastián | Carla | Willie | Armando |
|---|---|---|---|---|---|
| **Producto** | | | | | |
| Prioridades y hoja de ruta | A/R | I | C | C | C |
| Backlog al día (hoja y Asana) | A | R | C | I | I |
| Specs y criterios de aceptación | A/R | C | C | C | I |
| Validación con clientes | C | I | R | C | A |
| **Desarrollo** | | | | | |
| Arquitectura y decisiones técnicas | A/R | C | I | I | I |
| Ítems P2 y arreglos acotados | A | R | I | I | I |
| Revisión de PR | A/R | C | – | – | – |
| Despliegues a producción | A/R | C (R desde la fase 3, con lista) | I | – | – |
| Migraciones de base de datos | A/R | C | – | – | – |
| **Operación diaria** | | | | | |
| Revisión de alarmas y colas | A | R | – | – | – |
| Salud de la ingesta y cuota de Brandwatch | A | R | – | I | – |
| Comprobación de que salieron los correos | A | R | I | – | – |
| Incidentes | A/R | R (primer nivel) | I | I | I |
| Altas de usuarios, destinatarios, nombramientos | A | R | C | – | – |
| Importar exportes (Bunker) | A | R | C | – | – |
| **Datos y calidad** | | | | | |
| Búsquedas de Brandwatch y taxonomías | A/R | C | C | C | – |
| Alta de una agencia o marca | A | R | C | C | I |
| Calibración de umbrales y bandas | A | R | C | I | – |
| Muestras de revisión de textos y sentimiento | A | R (prepara) | R (revisa) | C | – |
| **Documentación** | | | | | |
| Documento técnico quincenal | A | R | I | I | I |
| Runbooks y CLAUDE.md | A | R | – | – | – |
| **Administración** | | | | | |
| Cuentas, costos y accesos (AWS, Brandwatch, DNS) | A/R | I | – | C | C |
| Presupuesto y proveedores | C | – | C | R | A |

### Qué no hace el apoyo sin Alejandro

Rotar credenciales, borrar datos o búsquedas, cambiar una búsqueda de Brandwatch, desplegar infraestructura (CDK), correr migraciones y enviar correos a clientes fuera del envío programado.

### Plan de onboarding

| Fase | Cuándo | Qué | Se da por cumplida cuando |
|---|---|---|---|
| 0 · Accesos | Antes del día 1 | Usuario propio de AWS de solo lectura más invocación de lambdas de consulta, GitHub con permiso de escritura por PR, Asana, Notion, cuenta en los dos tableros. Sin Brandwatch ni DNS. | Entra a todo con su propio usuario. |
| 1 · Lectura | Semana 1 | CLAUDE.md de los dos repos, este spec, el backlog y los runbooks. Sombra en la revisión diaria. | Explica el flujo de una mención de punta a punta y hace la revisión diaria acompañado. |
| 2 · Operación | Semanas 2 y 3 | Revisión diaria solo. Backlog y documento quincenal. Primer PR pequeño. | Cinco revisiones diarias seguidas sin corrección y un PR mergeado. |
| 3 · Autonomía | Desde la semana 4 | Ítems P2 propios, primer nivel de incidentes, despliegue de lambdas con lista de comprobación. | Atiende un incidente menor de principio a fin y lo documenta. |

### Rutina de operación (lo que hereda)

- **Diaria (20 a 30 min):** alarmas del canal de operación, colas de fallidos, última corrida de ingesta por cuenta, correos del día enviados, comprobación de textos (INT-02).
- **Semanal:** estado del backlog en hoja y Asana, importación de exportes pendientes, revisión de costos.
- **Quincenal:** documento técnico.
- **Trimestral:** recalibración de umbrales (paquete A).

### Cuándo activar el recurso

- **Siempre (horas base):** rutina diaria, backlog y documento.
- **Horas adicionales:** incidente abierto más de dos horas, ausencia de Alejandro, alta de una cuenta nueva, carga histórica o reproceso, semana previa a una presentación a cliente.
- **Escalamiento a Alejandro:** cualquier alarma de datos que dure más de 30 minutos, cualquier correo a cliente con un error, cualquier cosa de la lista «qué no hace».

**Horas:** hasta 25 por semana (10 de operación y documentación, 10 de backlog y arreglos, 5 de reserva). Empieza cuando el equipo lo indique. Por definir: horario y si hay guardia fuera de horario.

## 7. Decisiones

Tomadas por Alejandro el 8-dic:

- **Caso de 30 contra 90 (B1):** no hay caso anotado; lo elige quien hace la auditoría. Caso de trabajo: DF en ECO y Banco Popular en BrandIQ, Overview a 30 y a 90 días, empezando por el texto del periodo, el riesgo de crisis y los cambios contra el periodo anterior (filas 1 a 4 de la tabla).
- **Quién etiqueta (A2):** el etiquetado de los días del backtest lo hace el agente, leyendo las menciones de cada día y con una regla escrita de antemano. Alejandro revisa el resultado. Lo mismo para el mapa de tópicos a categorías ciudadanas (C2).
- **BrandIQ (A5):** antes de calibrar, revisión de los datos de cada marca contra lo que debería haber sido crisis y lo que no; el umbral sale de esa revisión. Portar los episodios queda para después de calibrar.
- **Sebastián:** hasta 25 horas por semana, con inicio cuando el equipo lo indique. Reparto propuesto: 10 h de operación diaria y documentación, 10 h de backlog y arreglos, 5 h de reserva para incidentes y cargas.
- **Gabinete para el cliente (C1):** sin datos ni búsquedas nuevas. Entra quien ya tiene acceso a la agencia Gobernadora, y ve el gabinete solo de las agencias que ya tiene asignadas; el personal de Populicom sigue viendo todas. No se crean usuarios nuevos en este paso. El lente ciudadano (C2, C3) se arma solo con lo que ya se recoge.

Regla de etiquetado para A2 (un día «merecía aviso» si cumple al menos una):

1. un hecho nuevo y negativo sobre la cuenta, recogido por dos o más medios;
2. una figura pública o una institución que la señala (legislatura, tribunal, contralor, gremio);
3. una queja que se repite en ciudadanía por encima de lo usual durante dos días o más.

No merece aviso: volumen alto por una nota neutral o positiva, ruido de pertinencia baja, o la repetición de un asunto ya avisado dentro del mismo episodio.

Abiertas:

- **Acceso a producción desde las sesiones en la nube.** Las credenciales de AWS del entorno son un marcador, no una llave válida: AWS las rechaza. Sin eso no se pueden correr A1, A2, B2 ni la revisión de BrandIQ. Opciones: guardar una llave de solo lectura en el entorno de la nube, o correr los scripts desde una sesión local.
- **Notion.** El conector ya funciona, pero el espacio alcanzó el límite de bloques de su plan y no admite contenido nuevo. El texto de la revisión del 8-dic está en `docs/tecnica/notion-registro-de-cambios-2026-12-08.md`.

## 8. Orden propuesto

| Cuándo | Qué |
|---|---|
| 8 y 9-dic | Visto bueno de este spec. D1 (documento, texto listo). RACI enviado para comentarios. B1. |
| 9 a 11-dic | A1 y B2: scripts de solo lectura y sus tablas. C1 (gabinete para el cliente). |
| 14 a 18-dic | A2 y A3 (umbral sugerido en pantalla). B3 (arreglos). C4 (historial y visualización de temas que vuelven). |
| 21-dic en adelante | C2 y C3 (lente ciudadano). A4, A5. Primera revisión quincenal del documento (22-dic). |

## 9. Al cerrar cada paquete

1. Actualizar en Asana «Update Notion doc», DSH-01 y las cuatro tareas creadas el 8-dic (alertas por cuenta, 30 contra 90, lente ciudadano, temas que vuelven). El RACI propuesto ya está en «RACI Chart».
2. Llevar el mismo estado a `Backlog Echo.xlsx`.
