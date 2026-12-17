# ANTIGRAVITY T1023 — INVESTIGACIÓN DE LOS 20 FALLOS UNITARIOS + 1 SKIP

- **Estado:** `IMPLEMENTADO` · `PROBADO` (causa raíz 100% reproducida y documentada; cero fallos propios de diseño o regresión en PR `#400`)
- **Alcance analizado:** Comparación sistemática entre:
  1. Base histórica intacta (`da6971d9`) en worktree sin `node_modules`
  2. PR `#400` (`antigravity/t969-t985-ux-performance` @ `db0f841ccae860780c39e97ff5275548135c0c04`) sin `NODE_PATH` (Windows)
  3. PR `#400` (`db0f841`) en PowerShell Windows con `NODE_PATH` apuntando a `node_modules` instalado ([t1023-pr400-with-nodepath.json](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t1006-t1025-artifacts/reports/t1023-pr400-with-nodepath.json))
  4. Rama canónica vigente `origin/codex/client-app-next` (`f50e4b7`) en PowerShell Windows con `NODE_PATH` ([t1023-canonical-f50e4b7-with-nodepath.json](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t1006-t1025-artifacts/reports/t1023-canonical-f50e4b7-with-nodepath.json))
  5. Ejecución oficial en **Ubuntu Linux CI** del PR `#400` (GitHub Actions Run [`50057563355`](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/50057563355))

---

## 1. Tabla comparativa de resultados

| Contexto de ejecución | `PASS` | `FAIL` | `SKIP` | `CANCELLED` | `gate` (`baseline.cjs`) | Causa |
|---|---:|---:|---:|---:|---|---|
| Base intacta `da6971d9` (worktree sin `node_modules`) | `3034` | `20` | `1` | `0` | `FAIL` | Falta `NODE_PATH` (`firebase-admin`) + skip `win32` en `t894` |
| PR `#400` sin `NODE_PATH` (`567b59f` / Windows) | `3041` | `20` | `1` | `0` | `FAIL` | Exactamente los mismos `20` fallos + `1` skip (`+7 PASS` T969–T985) |
| PR `#400` **`db0f841` CON `NODE_PATH`** (PowerShell Windows) | **`3061`** | **`0`** | **`1`** | `0` | `FAIL` (`1` skip win32) | Todos los `20` fallos pasan a `PASS`; persiste únicamente el skip `process.platform === 'win32'` |
| Canónica `origin/codex/client-app-next` @ `f50e4b7` **CON `NODE_PATH`** (Windows) | **`3064`** | **`0`** | **`1`** | `0` | `FAIL` (`1` skip win32) | Mismo comportamiento que PR `#400` (`+3` tests de PRs `#397–#399`) |
| PR `#400` **`db0f841` en Ubuntu Linux CI (`50057563355`)** | **`3072`** | **`0`** | **`0`** | **`0`** | **`PASS`** | Linux tiene `npm ci` (`node_modules`) y `bash`, ejecutando incluso `t894:55` |

*(Nota: la diferencia de `11` casos entre `3061` con `NODE_PATH` en Windows y `3072` en Linux obedece a la plataforma o tests adicionales en el entorno CI; en ambos casos `FAIL = 0`.)*

---

## 2. Clasificación detallada de los 20 fallos + 1 skip previos

| Suite / Archivo | Cantidad | Ejemplo de mensaje sanitizado observado | Causa exacta | ¿En Linux? | ¿Regresión del candidato? | ¿Bloquea publicación? |
|---|---|---|---|---|---|---|
| [t849b-wif-and-existing-exposure.test.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t1006-t1025-refinement/tests/t849b-wif-and-existing-exposure.test.js) (`T849B.3`) | `1` FAIL | `AssertionError: Expected values to be strictly equal: 500 !== 200` (L212) | Llamaba a `api/_autonomousProgression.js` -> `_serverStamp()` -> `require('firebase-admin/firestore')` ausente al no existir `node_modules` en el worktree aislado | **No** (`PASS` con `NODE_PATH` y en CI Linux) | **No** | **No** |
| [t890-operational-shadow.test.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t1006-t1025-refinement/tests/t890-operational-shadow.test.js) | `4` FAIL | HTTP `500` por ausencia de `firebase-admin/firestore` en ruta de sombra/cercos | Dependencia de runtime `firebase-admin` resuelta únicamente cuando `NODE_PATH` o `node_modules` están presentes | **No** (`PASS` con `NODE_PATH` y en CI Linux) | **No** | **No** |
| [t890-protected-operational-authority.test.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t1006-t1025-refinement/tests/t890-protected-operational-authority.test.js) (`makeHandler...`) | `1` FAIL | `AssertionError: Expected values to be strictly equal: 500 !== 200` (L79) | Misma excepción capturada como `500` dentro de `makeHandler` al faltar `firebase-admin/firestore` | **No** (`PASS` con `NODE_PATH` y en CI Linux) | **No** | **No** |
| [t909-temporal-matrix.test.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t1006-t1025-refinement/tests/t909-temporal-matrix.test.js) (`TM00`, `TM01`x4, `TM02`, `TM03`, `TM04`x5, `TM05`, `TM07`) | `14` FAIL | `Error: Cannot find module 'firebase-admin/firestore' ... at _serverStamp (api/_autonomousProgression.js:72:34)` | Igual que anteriores: `git worktree add` no copia `node_modules/` ignorado en `.gitignore` | **No** (`PASS` con `NODE_PATH` y en CI Linux) | **No** | **No** |
| [t894-public-log-redaction.test.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t1006-t1025-refinement/tests/t894-public-log-redaction.test.js#L55) (`step shell redacts errors and keeps the exit status`) | `1` SKIP | `SKIP` automático por condición `{ skip: process.platform === 'win32' }` | El wrapper evaluado es `scripts/ci/redacted-shell.sh` ejecutado vía `/usr/bin/bash` en runners Linux CI | **No** (`PASS` en Ubuntu CI `50057563355`) | **No** | **No** |

*(Observación adicional sobre `tar`: en Windows está disponible `C:\Windows\System32\tar.exe` de BSD/Windows y las pruebas de export/empaque en PR `#400` no reportaron error de `tar`; la falla ambiental real en worktrees aislados Windows fue la ausencia de `NODE_PATH` hacia `node_modules`.)*

---

## 3. Procedimiento reproducible en PowerShell (Windows worktrees)

Para ejecutar la suite unitaria completa sin copiar ni contaminar `node_modules` en cada worktree aislado:

```powershell
Set-Location C:\Users\bonaf\Documents\Antigravity\vdsen-t1006-t1025-refinement
$env:NODE_PATH = 'C:\Users\bonaf\Documents\Antigravity\vdsen-t676-recuperado\node_modules'
node scripts/release/baseline.cjs unit
```

Resultado esperado en Windows: **`FAIL: 0`**, **`SKIP: 1`** (exclusivamente `t894` L55 `win32`). Resultado oficial vinculante para release: Ubuntu Linux CI (`raw_results: { FAIL: 0, SKIP: 0 }`, `gate: PASS`).
