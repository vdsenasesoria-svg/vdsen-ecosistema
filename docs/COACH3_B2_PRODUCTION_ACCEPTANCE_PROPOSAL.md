# Propuesta de aceptación productiva Coach 3.0 — INACTIVA

Esta propuesta no reactiva T805 ni autoriza ninguna escritura. Requiere revisión del paquete protegido y autorización específica del propietario antes de ejecutarse.

## Contexto exacto propuesto

- Producto candidato: `ba751d1c55cd983a8a94ec1f0750418b38e59959`. Si el runtime finalmente publicado es otro, corregir y volver a revisar esta propuesta antes de pedir aprobación.
- Proyecto Firebase: `vdsen-ecosistema`.
- Origen: `https://vdsen-ecosistema.vercel.app`.
- Reglas Firestore requeridas: `72bc064271b6e6b609621213b027591a60da69f064f5978a987860c9d9687b6c`.
- Reglas Storage requeridas: `783c85fa6b821a176b51910884ae94d0e00df7d9fde81259b99da37b171960eb`.
- Publicación APP oficial: deployment OFF `dpl_t5jwPtXWFT5jRs6KXY9R1W3JNoXP`, run `46331280748`, runtime `ba751d1c55cd983a8a94ec1f0750418b38e59959`, estado VERIFIED. Evidencia oficial del ZIP: `sha256:c14b0970d1850c01761f11f87471ba9878138b0cd2d4f5e34e8d80fa572c083f`. Firestore publicado y leído en run `46329039938`, con readback independiente idéntico desde Firebase Console; Storage readback `46256524932`, IDENTICAL. El alias de producción puede servir el deployment de flota derivado de este mismo runtime, que se debe cotejar con la evidencia operativa final antes de cualquier prueba. Ningún cambio de runtime/reglas queda cubierto.
- Operación de aceptación propuesta: `COACH3-B2-PROD-ACCEPTANCE-20261129-01`.

## Excepción acotada que se propone al propietario

Permitir la preparación y uso de exactamente tres identidades ficticias: Coach A, Coach B y Cliente A. Correos únicos bajo `example.invalid`, nombres marcados como prueba y ningún teléfono real. No reutilizar identidades ni datos de clientes reales, incluido Ayrton. No conceder permisos IAM, acceso de API de pago ni autoridad sobre tenants existentes.

Las únicas escrituras de aceptación serían los registros de esas tres identidades y sus fixtures: un cliente ficticio propiedad de Coach A, un plan ficticio de visualización para ese cliente, un ejercicio de catálogo marcado como prueba y hasta dos imágenes neutras ficticias (una compartida y una particular). No incorporar estos UID al padrón comercial ni a las cohortes; no activar progresión numérica para los fixtures. Antes de cada escritura, comprobar que el destino pertenece al inventario creado por esta operación.

La excepción propuesta permitiría exclusivamente esas operaciones por las interfaces oficiales de Firebase Console y de App Coach/Cliente con sesiones legítimas, como excepción expresa al límite general de identidades/datos sintéticos de emulador y al límite A4 para esos fixtures. No autoriza scripts locales productivos, Admin SDK, migraciones, secretos, cambios de reglas, releases adicionales o cambios en fences. Cualquier alternativa mediante un workflow nuevo requiere su propia revisión protegida del código exacto antes de autorizar su ejecución.

Credenciales únicamente por el mecanismo seguro oficial o intervención directa del propietario cuando sea imprescindible; nunca en chat, código, informes ni evidencias. Esta propuesta no autoriza al agente a recuperar credenciales.

## Aceptación a acreditar

1. Navegación simplificada, expediente ficticio, menús móviles y acceso por teclado en el runtime servido.
2. Carga mediante selector de galería y opción de cámara; distinguir prueba del selector de una captura física real. Una captura física no observada permanece GAP.
3. Persistencia de la imagen compartida y su resolución en el catálogo.
4. Persistencia de la imagen particular del cliente ficticio y visualización en App Cliente con su identidad legítima.
5. Coach A y Cliente A acceden al recurso particular permitido; Coach B y un contexto sin sesión no acceden a ese recurso. Sólo se prueban los UID y paths ficticios del inventario.
6. La aceptación no modifica planes, registros, fotos ni identidades reales. La cobertura de las tres cohortes y sus 25 clientes/841 PID permanece exacta; Numeric Apply global permanece OFF.

Registrar por caso el resultado observado, las referencias ficticias y los hashes pertinentes. No registrar contraseñas, tokens, cookies ni datos de clientes reales. Los resultados del emulador permanecen separados de los productivos; ninguna inferencia ni GAP se cuenta como PASS.

## Vigencia y cierre propuestos

Máximo 120 minutos desde una autorización específica registrada contra el contexto definitivo anterior. Expira ante revocación, cambio de runtime/reglas o cualquier destino ajeno al inventario autorizado. No se activa por crear, abrir o integrar esta propuesta.

Conservar un inventario aislado y claramente marcado de los fixtures para revisión del propietario; no realizar borrados irreversibles con esta propuesta. Una limpieza posterior requerirá la autorización específica que corresponda a los objetos concretos. Cerrar las sesiones de prueba y devolver el acceso al propietario mediante el mecanismo seguro permitido.

Si no se concede esta excepción o falta una sesión legítima necesaria, reportar la aceptación productiva correspondiente como GAP. No declarar COMPLETADO mientras permanezca pendiente la aceptación requerida.
