# 14. Registro de cambios (para pegar en Notion, bajo «Documentación Técnica»)

No se pudo crear en Notion el 8-dic-2026 (dos intentos, el segundo con el conector ya conectado): el espacio alcanzó el límite de bloques de su plan. Este archivo es el texto listo para pegar.

Qué cambió en la plataforma desde la última revisión de la documentación. Se actualiza cada dos lunes. Las páginas 1 a 13 de Notion se escribieron el 27 de mayo de 2026: donde esta página contradiga a una de ellas, vale esta página hasta que aquella se reescriba.

**Última revisión:** 8 de diciembre de 2026. **Próxima:** 22 de diciembre de 2026.

## Revisión del 8 de diciembre de 2026

Cubre lo publicado del 4 de noviembre al 8 de diciembre.

### Publicado el 8 de diciembre

- Vista de gabinete para el cliente: entra quien tiene asignada la agencia de la Gobernadora y alguna más, y ve solo las suyas. Recargar `/exec` ya no da error.
- Lente ciudadano bajo la Tabla y la Sala: conversación en redes por tema, con las publicaciones de personas aparte de las de páginas y sin contar dos veces lo que está en dos agencias.
- Narrativas: lista y marca de los temas que se apagaron y volvieron. El agrupador guarda desde hoy el historial de estados.
- 30 contra 90 días: un cambio contra un periodo anterior que no está entero dentro de la cobertura sale «sin base»; la tarjeta de riesgo dice contra qué se mide; la lista de Menciones usa la misma ventana que el resto.
- Textos del periodo: lo que lee el modelo sale del mismo universo que las tejas, la muestra se reparte en el tiempo en ventanas de más de 31 días y el texto ya no se corta a media frase.
- Backtest del aviso de crisis por agencia (150 días, 72 días etiquetados): el umbral 0.40 se mantiene; lo que sobra es repetición dentro de un mismo episodio.

### Ingesta de Brandwatch

- Cada corrida pide 500 menciones por página en lugar de 100. Una ventana de 8 horas cabe en una página y la corrida baja a una petición por búsqueda.
- La ingesta cede su turno cuando ve la cuota alta y tiene tiempo máximo por petición.
- Si una búsqueda agota sus reintentos por límite de cuota, la corrida se detiene y esa búsqueda va primero en la siguiente.
- La alarma de ingesta callada avisa en 15 minutos (antes 60).
- Las caídas del propio Brandwatch no cuentan contra el criterio de 7 días sin incidentes.

### Lectura y textos generados

- Los correos y el Overview muestran los asuntos abiertos y el nivel sostenido: una variación siempre va con su nivel al lado.
- Una variación sin su nivel ya no puede salir en un correo: si el corrector no la arregla, el código añade el nivel o quita la frase.
- Revisor de textos por código: sin signo doble en las variaciones, dirección contra cifra tratada como defecto, y chequeo del titular.
- Verificador final (motor 1.4.0): lee el texto que se va a enviar contra las menciones y quita la oración que no se sostiene.
- Pendiente: medir la tasa de defectos con el verificador final en producción. Las dos mediciones anteriores dieron 12,3 % y 18,5 %; la meta es menos de 10 %.

### Correos

- Crisis por episodio: primer aviso, reavisos con «desde cuándo y qué cambió» y correo de cierre cuando el índice vuelve bajo el umbral.
- Aviso por un día ya cerrado: si ayer terminó sobre el umbral sin aviso, sale a partir de las 8:00 a. m. de Puerto Rico.
- Formato «Primera plana»: titular primero y prosa sin cifras; las cifras van en los datos clave.
- Reinvitar a una cuenta existente reenvía la invitación y no duplica el usuario.

### Alertas

- La pantalla de Alertas está disponible para todo usuario activo con esa página permitida; crear o editar reglas sigue pidiendo permiso de administrador o editor.
- Una sola vista: estado, riesgo con sus avisos, episodios y reglas, y sigue el selector de fechas.
- Las reglas por mención (palabra clave, pico de volumen, sentimiento negativo) tienen espera por regla, para no mandar un correo por mención.

### Operación y monitoreo

- Alarmas de errores para los 12 procesos.
- Alarma si las métricas del día no se calculan.
- Alarma si una agencia lleva más de 240 minutos hábiles sin menciones nuevas.
- Alarmas de errores 5xx de la web.

### Inteligencia artificial

- Conexión única con Claude para el motor de redacción y el asesor (fases 1 a 3). Falta migrar clasificación y resúmenes.

### Seguridad

- La web verifica la firma de la sesión.
- Los reportes quedan aislados por agencia.

### Datos y cobertura

- DDEC: el nuevo Secretario, Carlos J. Ríos Pierluisi, está en la búsqueda y en el tópico «Gestión del Secretario».
- AAA sigue en pausa desde el 22 de octubre: no recibe menciones y conserva su histórico.
- DF entra por Brandwatch desde el 22 de octubre; X, TikTok y YouTube solo llegan si se importan exportes.

### BrandIQ (Consumer Echo)

- T-Mobile Puerto Rico es la cuarta marca; ocupa el cupo de búsqueda que era de Medalla, cuya recogida está en pausa.
- Oriental Bank es marca propia y sigue siendo competidor de Popular.
- Liberty y Claro entran como competencia de T-Mobile dentro de su misma búsqueda.
- El riesgo de crisis y la salud de marca se leen contra la historia de cada marca.
- Se puede pausar la recogida de una marca sin apagarla.

## Páginas de Notion que quedaron desactualizadas

Se reescriben en las próximas revisiones, en este orden:

1. **3. Lambdas** y **13. Observabilidad**: hay más procesos y más alarmas de los que describen.
2. **2. Pipeline de datos** y **7. Integraciones**: ingesta con modos y cortacircuitos, fuentes importadas, unicidad de menciones por agencia.
3. **5. Métricas**: el riesgo de crisis usa la fórmula V5.3, con severidad y velocidad relativas a la propia agencia.
4. **12. Runbooks**: correo de crisis por episodio, importación de exportes, pausa de una agencia.
5. **10. Autenticación y seguridad** y **8. API interna**: permisos por página y por agencia, rutas nuevas.
6. **4. Modelo de datos**, **6. Motor de narrativas**, **9. Frontend**, **11. Despliegue** y **1. Arquitectura**.

La portada de la documentación nombra a DDEC como cliente de referencia; hoy hay tres agencias activas (DDEC, DF y Gobernadora) y dos sin recogida (AAA y SGPR).

## En curso

Spec del 8 de diciembre (`docs/tecnica/spec-pendientes-2026-12-08.md`): umbral de alertas calibrado por cuenta, auditoría de diferencias entre 30 y 90 días, dashboard de gobierno con gabinete y lente ciudadano, y visualización de temas que desaparecen y vuelven.
