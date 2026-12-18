# T1090 · Higiene de procesos y puertos en las pruebas locales

## Problema
La familia `scripts/e2e-client-chain/*` usa puertos FIJOS: Auth 9099, Firestore 8085, hub del emulador 9150, app 5199, Chrome 9334/9336 (y el gate de emuladores 8085/9099/9150). Dos corridas a la vez, o un emulador huérfano, producen `port taken` o, peor, un timeout de 10 minutos porque el navegador habla con el emulador de OTRA corrida.

## Regla
Un proceso **no se detiene porque ocupe un puerto**. Antes de actuar se verifica pid, nombre, línea de comandos y si desciende de la sesión propia. Solo se detiene lo que esta sesión inició, por pid.

## Herramienta (`scripts/dev/e2e-ports.cjs`, sin dependencias)
```powershell
node scripts/dev/e2e-ports.cjs status --profile client-chain     # quién tiene cada puerto; solo lectura; exit 3 si alguno está ocupado
node scripts/dev/e2e-ports.cjs run --profile client-chain -- node scripts/e2e-client-chain/t598-logbook-sync-e2e.cjs
```
- `status`: por puerto, `pid`, `name`, `commandLine` y `relation` = `CHILD_OF_THIS_PROCESS` | `SAME_WORKTREE_COMMAND_LINE` | `FOREIGN` | `UNKNOWN`. Nunca recomienda detener.
- `acquire`/`run`/`release`: cerrojo cooperativo por perfil (`%TEMP%/vdsen-e2e-locks/<perfil>.lock.json`). Se niega si hay puertos ocupados o si otro dueño VIVO tiene el cerrojo; un cerrojo de un pid muerto se reclama; solo el dueño lo libera. `run` libera también si el comando falla.
- `VDSEN_E2E_LOCK_DIR` cambia la carpeta del cerrojo (pruebas).

## Aislamiento real
Mientras los scripts tengan puertos fijos, el aislamiento entre dos árboles de trabajo es **secuencial** (el cerrojo lo impone). Para paralelismo verdadero hace falta parametrizar los puertos de la familia (cambio mayor, no hecho aquí) o usar otra máquina/contenedor. Los emuladores arrancados con `emulators:exec` salen con la orden; si una corrida se interrumpe, `status` muestra el huérfano y su relación antes de decidir.

## Diferencias Windows / Linux
Windows: el detalle del dueño viene de `Get-NetTCPConnection` + `Win32_Process` (PowerShell); Linux: `ss -ltnp` + `/proc`. Las pruebas del emulador se lanzan desde PowerShell (Git Bash rompe dos pruebas por `tar`).
