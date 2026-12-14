# COR-07 · Destinatarios distintos por tipo de correo

Estado: spec para implementar · Fecha: 13-dic-2026 · Vence: 18-dic-2026 · Esfuerzo: 8 a 10 h
Responsable: Alejandro · Depende de: nadie

## 1. Problema

Cada agencia tiene una sola lista (`report_configs.recipients`) que usan el Diario y el
Semanal. Para mandar solo el Semanal a dos personas externas de DDEC se montó una salida
aparte que nadie ve ni puede editar desde Configuración, y hay una corrección automática
que vuelve a meter a dos destinatarios aunque se quiten en pantalla.

## 2. Cómo está hoy (verificado en código)

| Pieza | Dónde | Qué hace |
|---|---|---|
| Lista única | `packages/database/src/schema/reports.ts:16-49` | `recipients` jsonb; no hay columna por tipo |
| Envío programado | `infra/lambda/weekly-report/index.ts:282-369` | Diario y Semanal leen `inputs.recipients` |
| Lista vacía | `index.ts:332-339` | Salta los dos tipos juntos y lo anota bajo la plantilla del Diario |
| Composición adelantada | `index.ts:306, 316` | Solo corre si `recipients` no está vacía |
| Regla «solo el Semanal» | EventBridge `eco-weekly-report-ddecpr-vero-manual` (fuera de CDK) | Viernes 19:00 UTC; invoca con `reportType:'weekly'` y `recipients` para las dos externas de DDEC |
| Corrección automática | `index.ts:2165-2184` | Repone lquinones@ y grosado@ en DDEC cuando falta alguno. **No mira `updated_by`** |
| Siembra | `index.ts:2102-2128` | Pisa `recipients` solo si `updated_by IS NULL` |
| Pantalla | `apps/web/src/app/settings/reports/page.tsx:364-389` | Un solo campo de destinatarios (máx. 20) |
| API | `apps/web/src/app/api/reports/config/route.ts` | GET/PUT con `manage_templates`; `updatedBy` queda **null** si el correo de quien guarda no está en `users` (149-153, 171) |
| Bienvenida | `apps/web/src/lib/email/welcome.ts:71-102` | Estar en `recipients` = recibe ambos; `weekly_report_optin` = solo Semanal (solo es un registro) |
| Alertas | `alert_rules.notify_emails` | Ya tienen lista propia por regla. **Fuera de alcance** |

No hay ninguna prueba de la resolución de destinatarios, de la corrección automática ni de la API.

## 3. Alcance

Entra:
- Lista propia para el Semanal, editable en Configuración.
- Que un cambio hecho en pantalla no se revierta.
- Retirar la regla de EventBridge hecha a mano y la reposición automática de DDEC.

No entra:
- Alertas (ya son por regla).
- Preferencias por persona (darse de baja uno mismo).
- Correos de Crisis y Nombramiento.

## 4. Diseño

### 4.1 Datos
Columna nueva `report_configs.weekly_recipients jsonb NULL`.

- `NULL` = el Semanal usa la lista del Diario (comportamiento de hoy; ninguna agencia cambia al desplegar).
- Arreglo (aunque esté vacío) = lista propia del Semanal. Vacío significa «no enviar el Semanal».

`recipients` no se renombra: sigue siendo la lista del Diario. Así no se toca ningún lector existente.

La columna se crea con el patrón de la lambda (`ALTER TABLE … ADD COLUMN IF NOT EXISTS` en
`ensureReportsSchema`, como `weekly_enabled` en `index.ts:2035-2037`) y se agrega al esquema
Drizzle y a una migración `0014_*.sql` de registro. **Orden obligatorio:** primero desplegar la
lambda e invocarla una vez (crea la columna), después mergear la web. Drizzle selecciona todas
las columnas del esquema y la web se cae si la columna no existe.

### 4.2 Lambda
- Función única `recipientsFor(cfg, type)`: Diario → `recipients`; Semanal → `weekly_recipients ?? recipients`.
- La verificación de lista vacía y la composición adelantada pasan a ser por tipo. Si el Diario
  no tiene destinatarios pero el Semanal sí, el Semanal sale; el salto se anota con la plantilla del tipo que se saltó.
- `event.recipients` sigue sobreescribiendo para pruebas.
- Se elimina el bloque de reposición de lquinones@/grosado@ (`index.ts:2165-2184`).
- La siembra deja de pisar `recipients` en filas existentes: solo inserta si la fila no existe.
  Con esto se cierra el caso de `updated_by` nulo.

### 4.3 API y pantalla
- PUT/GET de `/api/reports/config` aceptan y devuelven `weeklyRecipients` (misma validación: arreglo, máx. 20, formato de correo; `null` permitido).
- Si quien guarda no está en `users`, la API responde 409 con mensaje claro en vez de guardar con `updated_by` nulo.
- En `/settings/reports`: el campo actual se rotula «Reciben el Diario». Debajo, interruptor
  «El Semanal va a las mismas personas» (encendido = `null`). Apagado muestra un segundo campo
  «Reciben el Semanal», precargado con la lista del Diario.
- «Probar semanal» sin destinatarios explícitos usa la lista del Semanal.

### 4.4 Migración de DDEC y retiro de lo manual
En este orden, el mismo día y antes del viernes:
1. Guardar en DDEC `weekly_recipients` = lista del Diario + las dos externas.
2. Generar el Semanal de DDEC en modo de prueba y confirmar los destinatarios resueltos.
3. Borrar la regla `eco-weekly-report-ddecpr-vero-manual`.
4. Quitar la sección de esa regla de `CLAUDE.md`.

Si se hace 1 sin 3, las dos externas reciben el Semanal dos veces.

## 5. Criterios de aceptación

1. En Configuración se puede dejar una lista para el Diario y otra para el Semanal, por agencia.
2. Quitar a lquinones@ o grosado@ de DDEC en pantalla se mantiene después de 2 horas y de un arranque en frío de la lambda.
3. La regla `eco-weekly-report-ddecpr-vero-manual` ya no existe y el Semanal del viernes llega una sola vez a cada persona, incluidas las dos externas.
4. Una agencia sin lista propia del Semanal se comporta igual que hoy.
5. Pruebas automáticas de `recipientsFor` (cuatro casos: nulo, propia, propia vacía, Diario vacío con Semanal lleno) y de la validación de la API.

## 6. Plan de trabajo

| Paso | Horas |
|---|---|
| Columna, esquema y `recipientsFor` con pruebas | 2 |
| Verificaciones por tipo, retiro de la reposición y de la siembra que pisa | 2 |
| API y pantalla | 2.5 |
| Despliegue en orden, migración de DDEC, retiro de la regla | 1.5 |
| Verificación del viernes 18 (envío real) | 0.5 |

## 7. Riesgos

- **Doble envío a las externas de DDEC** si se desordena el punto 4.4.
- **Web caída** si se mergea antes de que exista la columna.
- **DF** solo envía después de una importación nueva (`hasImportSinceLastSend`, `index.ts:2761-2775`, por plantilla): un envío de prueba del Semanal cuenta como enviado. Probar DF solo en modo de prueba.
- `send-test` pasa el `sub` de Cognito como `triggeredBy` y la columna apunta a `users.id`; el registro puede fallar en silencio. Se corrige de paso (resolver el `id` por correo).

## 8. Preguntas abiertas

1. ¿Las dos externas de DDEC deben recibir también el Diario, o se quedan solo con el Semanal? El spec asume solo Semanal.
2. `weekly_report_optin` queda como registro histórico. ¿Lo retiramos o lo dejamos?

### Decisiones (13-dic-2026)

- Las dos personas externas de DDEC reciben solo el Semanal.
