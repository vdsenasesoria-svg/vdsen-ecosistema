# T1189 — Investigación de PDF Diferido (`_ensureClientJsPDF`) y Parche de Integración Offline

## 1. Diagnóstico Actual en `codex/client-app-next` (`725a323`)
- `_ensureClientJsPDF(timeoutMs = 12000)` en `vdsen-cliente.html` carga `jspdf.umd.min.js` desde `cdnjs.cloudflare.com` únicamente bajo demanda (cero carga bloqueante en arranque).
- Si no hay red o la descarga tarda > 12s, ambos puntos de entrada (`downloadMyPlanPDF` y `exportPDF`) capturan el rechazo limpiamente y muestran un mensaje claro al usuario sin prometer éxito ni colgar la interfaz.
- `sw.js` (`legacy-v13`) excluye `cdnjs` de `PRECACHE` por política de instalación limpia.

## 2. Comportamiento Offline Post-Instalación
- **Sin caché previa:** falla cerrado de forma explícita (`"Se requiere conexión para descargar el generador de PDF"`).
- **Con caché de navegador/runtime tras primera generación:** puede servir el script cacheado mientras el navegador conserve la respuesta HTTP cacheable.

## 3. Parche Separado Propuesto para `sw.js` (Solo para Revisión del Integrador)
No se modifica `sw.js` directamente para evitar colisiones con el trabajo paralelo de Claude. Si se desea garantizar PDF offline determinístico tras la primera exportación exitosa:

```js
// En sw.js (fetch handler), solo para la URL exacta de jsPDF ya verificada:
if (url.href === 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js') {
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(event.request);
      if (hit) return hit;
      const res = await fetch(event.request);
      if (res && res.ok) cache.put(event.request, res.clone());
      return res;
    })
  );
}
```
