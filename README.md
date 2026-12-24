# Agents Muejeje

Plugin local para Codex y Claude Code. Delega objetivos, contrasta revisiones independientes y recupera solo la parte de cada respuesta que necesitas.
El motor envía el objetivo sin añadir roles ni prompts de personalidad. El proveedor
elige su flujo de trabajo dentro de los permisos concedidos.

## Instalación desde el ZIP o el repositorio

Necesitas Node.js 22.13 o posterior y los ejecutables
nativos que vayas a usar en el PATH. Autentícate con cada CLI por su vía habitual.
Git es necesario para editar o emitir recibos. Se probaron Codex 0.180.0 y Claude
Code 2.1.358.

Descomprime el ZIP. Si trabajas desde el repositorio, ejecuta primero
`npm ci --omit=optional` para preparar el paquete. Usa la carpeta que contiene `marketplace/` para los comandos de instalación.

### Desde Codex

```sh
codex plugin marketplace add ./marketplace
codex plugin add agents-muejeje@muejeje
codex mcp list
```

Comprueba que aparece `muejeje` y abre una sesión nueva. El plugin usa las CLI
locales. No instala perfiles, scripts de inicio ni modelos. Al actualizar,
vuelve a preparar el paquete y ejecuta de nuevo `codex plugin add agents-muejeje@muejeje`.
Para retirarlo, usa `codex plugin remove agents-muejeje@muejeje`.

### Desde Claude Code

Carga la misma carpeta de plugin para una sesión, sin editar la configuración del proyecto.

```sh
claude --plugin-dir ./marketplace/plugins/agents-muejeje
```

La skill opcional `muejeje` describe cómo pedir revisiones, delegar y recuperar
trabajos. El MCP funciona por sí solo. En Claude Code, la delegación sin
proveedor explícito elige Codex. En Codex elige Claude.

## Ejemplos

> Delega en Claude una revisión del diff con recibo. Devuélveme primero la respuesta
> literal de Claude y después tu evaluación de los hallazgos.

> Pide a Claude que implemente la validación en un worktree. Mientras trabaja,
> consulta los modelos disponibles en Codex. Cuando termine, pide a Codex una
> revisión con recibo en el worktree que devolvió Claude. No integres los cambios.

> Contrasta este cambio con Claude y Codex mediante compare. Comprueba los
> hallazgos críticos y señala dónde discrepan. Lee solo la evidencia necesaria.

> Retoma el último trabajo de este proyecto. Busca "timeout" en su respuesta
> y tráeme un máximo de 300 tokens alrededor del hallazgo.

## Proveedores

| `provider` | `transport` | Capacidades |
| --- | --- | --- |
| `claude` | `cli` | [Claude Code](https://code.claude.com/docs/en/cli-reference) con `--print`, `--output-format stream-json`, `--session-id` o `--resume`. Modelo y esfuerzo opcionales. |
| `codex` | `app-server` | [App Server](https://developers.openai.com/codex/app-server/) por stdio. Descubre modelos, esfuerzos y skills, abre o reanuda hilos y admite `turn/steer` y `turn/interrupt`. |
| `codex` | `sdk` | [SDK oficial de TypeScript](https://developers.openai.com/codex/sdk/). Usa `startThread`, `resumeThread`, `runStreamed` y `AbortSignal` con el ejecutable local. |

Para el proveedor Codex, el transporte predeterminado
es App Server. `requires` filtra por capacidades declaradas en el registro. Por ejemplo,
`["steer"]` selecciona App Server. `requireSteer: true` tiene el mismo efecto.
Si falla la elección o la ejecución, el objetivo no se reenvía a otro proveedor.

## Herramientas MCP

| Herramienta | Uso |
| --- | --- |
| `capabilities` | Sin argumentos devuelve los adaptadores. Con `cwd` y `check: true` comprueba instalación y sesión local sin solicitar inferencia ni mostrar identificadores de cuenta. Con `provider` y `cwd` consulta versiones o el catálogo real de Codex con `model/list` y `skills/list`. |
| `delegate` | Requiere `goal` y la ruta absoluta `cwd`. Admite `provider`, `transport`, `requires`, `access`, `model`, `effort`, `sessionId`, `review`, `targetRef` y `waitMs`. |
| `compare` | Solicita dos revisiones simultáneas de solo lectura para el mismo `cwd` y `goal`. Admite `targetRef`, `claude` y `codex` con selecciones de modelo y esfuerzo independientes. |
| `poll` | Recupera un trabajo por `jobId`. Acepta `after` con el último `cursor`, `waitMs` y `offset` para continuar una respuesta. |
| `jobs` | Lista los cinco trabajos más recientes del `cwd` original. Acepta `limit` de 1 a 20. Con `usage: true` incluye tokens y costes disponibles por trabajo. |
| `steer` | Añade `message` a un `jobId` con `steerable: true` desde la conexión que lo ejecuta. |
| `interrupt` | Solicita cancelar un `jobId`, incluso desde otro proceso que comparta la misma base local. Confirma el estado con `poll`. |
| `verify_review` | Comprueba el recibo, el texto guardado y el estado actual de Git por `jobId`, sin gastar un turno. Usa `full: true` para recibir el documento completo. |

### Respuesta directa o en segundo plano

```json
{
  "goal": "Revisa el diff y explica cómo reproducir cada fallo.",
  "provider": "claude",
  "cwd": "/home/ana/proyecto",
  "review": true,
  "waitMs": 20000
}
```

Por defecto `delegate` espera 20 segundos. Si termina, el primer bloque
`content[0].text` lleva la respuesta original o la primera página. El último
bloque contiene JSON con los identificadores y, si queda texto, `nextOffset`.
Un trabajo pendiente devuelve solo ese bloque de control.

Con `waitMs: 0` recibes el `jobId` de inmediato. Si vence la espera, el trabajo
continúa. Consulta `poll` con esperas de hasta 25 segundos. Un `progressToken`
activa notificaciones de progreso. Cada trabajo retiene los 32 eventos más
recientes. `missedEvents` indica que el cursor quedó atrás. Cancelar una espera
de `poll` conserva el trabajo. Cancelar la petición inicial de `delegate` durante
la espera solicita interrumpirlo.

Para continuar un turno terminado, envía otro `delegate` con el mismo `provider`,
`sessionId`, `cwd` original y el nuevo objetivo. Indica los permisos en cada
turno. Las sesiones de escritura reutilizan su worktree. La disponibilidad
del historial depende de la CLI nativa.

## Control del contexto

En `delegate`, `compare` y `poll` puedes elegir la vista.

| `view` | Qué recibe el cliente |
| --- | --- |
| `compact` (predeterminada) | Una sola copia del texto, hasta 1024 tokens, y metadatos para continuar. Sin historial de eventos ni duplicado en `structuredContent`. |
| `status` | Estado e identificadores, sin cargar la respuesta en el contexto del cliente. |
| `full` | Página ampliada con `structuredContent`, eventos, uso disponible y recibo para clientes que necesiten la estructura de la versión 0.4. |

`maxTokens` permite elegir entre 64 y 8192 tokens de texto por página. El
límite excluye metadatos y envoltorios MCP. Se calcula localmente con
`o200k_base`. Otros tokenizadores pueden contar de forma diferente. La vista
ampliada sin límite explícito admite hasta 12 000 unidades UTF-16. Las
secuencias largas sin espacios pueden producir páginas menores. Sigue
`nextOffset` como `offset` para reconstruir el texto exacto. El límite de
almacenamiento por respuesta es un millón de unidades UTF-16.

Para localizar evidencia en una respuesta, usa `poll` con `match` literal
sensible a mayúsculas. Devuelve un extracto desde la línea del hallazgo o
un poco antes de la coincidencia. Para buscar la siguiente aparición, pasa
`matchOffset + 1` en `offset`. Sin coincidencia devuelve `found: false`.

```json
{"jobId":"bc7dcfde-957d-4826-b6f0-66f78592e388","match":"timeout","maxTokens":256}
```

La paginación reduce el contexto recibido por el anfitrión. El proveedor
sigue generando la respuesta completa. `jobs` muestra los valores de uso
que cada proveedor comunica. Un coste ausente significa desconocido.

### Revisión conjunta

```json
{
  "cwd": "/home/ana/proyecto",
  "goal": "Busca pérdidas de datos al cancelar una operación.",
  "claude": {"model": "sonnet", "effort": "high"},
  "codex": {"effort": "high"},
  "maxTokens": 512
}
```

`compare` envía el objetivo a ambos proveedores y consume dos turnos.
La CLI de Claude y el App Server de Codex examinan el mismo árbol bajo una
reserva común. Cada uno recibe un formato de salida breve y genera hasta
50 hallazgos. Se agrupan únicamente coincidencias de archivo, línea y título
normalizado. El resumen ordena por gravedad y señala prioridades distintas.
La coincidencia textual no garantiza que los diagnósticos sean equivalentes.

Para leer las pruebas originales solicita `poll` con `part: "claude"` o
`part: "codex"` y, opcionalmente, `match`. El recibo vincula ambos informes.
Si un proveedor falla, cambia el árbol o el formato es inválido, no se emite
recibo. Los informes disponibles se conservan para inspección.

### Traspaso explícito entre proveedores

```json
{
  "provider": "codex",
  "cwd": "/home/ana/proyecto",
  "goal": "Contrasta la explicación con las pruebas del repositorio.",
  "handoff": {"jobId": "bc7dcfde-957d-4826-b6f0-66f78592e388", "maxTokens": 512}
}
```

Usa este argumento de `delegate` solo cuando esté autorizado compartir el
extracto con el destinatario. Requiere un trabajo completado del mismo
directorio y un proveedor explícito. El extracto viaja marcado como dato
externo, sin historial, eventos ni credenciales del trabajo. Puede incluir
datos sensibles escritos en la respuesta. `handoff.offset` permite elegir
el inicio y `source.nextOffset` indica si quedó texto por enviar.

## Permisos, custodia y revisión

- Usa proyectos y configuraciones locales de confianza. El proveedor elegido
  puede recibir el objetivo y los archivos que lea. Las herramientas, extensiones
  y hooks nativos pueden ejecutar código.
- `read-only` es el valor predeterminado. Codex solicita ese sandbox y
  `approvalPolicy: never`. Claude usa `plan` y limita las herramientas a
  `Read`, `Glob` y `Grep`.
- `workspace-write` crea un worktree separado desde el commit HEAD. No copia
  cambios locales pendientes. Devuelve `worktreeRoot`, `baseCommit` y
  `effectiveCwd`. Claude usa `acceptEdits` con sus skills y subagentes nativos.
  `--permission-prompts none` deniega acciones que necesiten aprobación.
  El modo de Claude no proporciona aislamiento del sistema operativo.
- El plugin desactiva su propia carga en los hijos Codex, restringe servidores
  MCP externos en Claude y evita exponer herramientas al recibir la marca de
  proceso hijo. Estos controles limitan ciclos dentro del puente.
- Un índice exclusivo de SQLite impide solapar escritores y revisiones con
  recibo dentro del mismo repositorio Git, incluidos worktrees enlazados,
  para procesos que compartan la base de datos. Editores externos y otras
  instalaciones siguen pudiendo modificar archivos.
- `review: true` exige lectura. Para revisar una implementación, pasa el
  `worktreeRoot` devuelto como `cwd`. Si indicas `targetRef`, utiliza una
  referencia completa como `refs/heads/main` y describe la comparación en el
  objetivo. El motor compara las huellas de Git antes y después, incluidas
  las modificaciones sin preparar y los archivos sin seguimiento. Los archivos
  ignorados quedan fuera. Si hay diferencias o incertidumbre, no emite recibo.
- El recibo vincula proveedor, sesión, modelo y esfuerzo solicitados, objetivo
  inicial, conjunto de cambios y respuesta mediante huellas SHA-256.
  `fresh` significa que la huella coincide. No implica aprobación ni ausencia de
  errores. `stale` indica cambios e `indeterminate` indica una comprobación inconclusa.
  Los recibos son evidencia local sin firma.
- El usuario decide cuándo integrar y retirar el worktree. La cancelación
  conserva los cambios ya escritos.

## Persistencia y recuperación

La base SQLite `jobs.sqlite` guarda metadatos, eventos abreviados, respuestas
y recibos en texto sin cifrar. Se usa `MUEJEJE_HOME` si el proceso lo recibe,
después `PLUGIN_DATA` de Codex y por último `$XDG_STATE_HOME/agents-muejeje`
o `~/.local/state/agents-muejeje`. Conserva esa carpeta fuera del repositorio.
Los worktrees viven en su subdirectorio `worktrees`. No hay borrado automático.
Dos anfitriones pueden usar ubicaciones distintas. La custodia compartida y
los traspasos por identificador requieren la misma base local.

Cada proceso admite cuatro turnos simultáneos de hasta 30 minutos. Los trabajos
se ejecutan mientras el MCP está abierto. Al cerrarse solicita cancelarlos.
Los resultados terminados sobreviven al reinicio. Si desaparece el proceso
coordinador, el estado `orphaned` conserva la custodia. Comprueba que el agente
y sus procesos hijos hayan terminado antes de recuperar un trabajo. En una
copia del código fuente, apunta `MUEJEJE_HOME` al directorio que contiene esa
base y ejecuta `npm run recover -- JOB_ID --confirmed-stopped`.

## Desarrollo

`src/index.mjs` es la única entrada del MCP. `src/delegate-agent.mjs` coordina
el ciclo de vida. `src/provider-registry.mjs` selecciona el adaptador y
`src/providers/` implementa las interfaces nativas.

- `npm start` sirve el MCP por stdio.
- `npm run ci` valida fuentes y ejecuta la suite sin cuentas ni llamadas a modelos.
- `npm run bench:context` compara los tokens del JSON MCP serializado en ambas vistas con respuestas sintéticas y comprueba que el texto se recupera sin pérdidas.
- `npm run prepare` actualiza la copia del código y dependencias del plugin.
- `python3 scripts/package-plugin.py` genera el ZIP instalable en `dist/`.
