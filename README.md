# OpenKran 0.1

Cliente Git personal para Linux. Ejecuta `./openkran` desde esta carpeta para compilar y abrir. Para arrancar sin compilar usa `src-tauri/target/debug/openkran`. Este entorno incluye Rust en .cargo-local y .rustup-local. En otra máquina instala Rust estable, Git, WebKitGTK 4.1 y las dependencias de desarrollo de Tauri 2.

## Uso  

Abre solo repositorios de confianza. Git puede ejecutar hooks, filtros y asistentes configurados localmente. Para clonar elige una carpeta vacía y usa una URL SSH o HTTPS sin secretos. Configura previamente las claves o el gestor de credenciales de Git. No hay inicio de sesión integrado.

- Ctrl+O abre una carpeta. Ctrl+F filtra los commits cargados. Ctrl+R actualiza.
- Un clic en una rama del panel local lleva a su commit; el doble clic cambia de rama. Usa los tres puntos para ver sus acciones. El selector superior filtra y cambia ramas locales. El botón a su lado permite fijar un destino por rama y comprobar posibles conflictos sobre los commits conocidos, sin hacer merge ni Fetch. La opción de PR abre la comparación web si la rama ya está publicada en el mismo remoto. Arrastra los bordes de los paneles para cambiar su ancho. ↑ y ↓ muestran commits pendientes respecto de la última referencia de seguimiento local (usa Fetch para actualizarla).
- Selecciona un commit para ver sus archivos. Summarize changes muestra un resumen local de un commit existente sin modificarlo. Pulsa un archivo para ver el diff. Rama parte del commit seleccionado o de HEAD en la vista Cambios.
- Usa + y − para preparar o retirar archivos. Ctrl+Enter confirma desde el mensaje. El commit incluye todo el índice. Suggest message propone un título y una descripción editables con los archivos preparados, usando reglas locales, sin IA, red ni acceso al contenido del diff.
- Pull sigue usando avance rápido obligatorio. La flecha elige la acción del botón (avance rápido, merge si diverge, rebase o Fetch All) para ese repositorio sin ejecutar nada al seleccionar. Push muestra su destino y envía directamente a la rama de seguimiento. Si todavía no hay destino, usa Set Upstream o publica desde el menú de la rama. Stash incluye archivos nuevos.
- Al quedar limpio el repositorio se oculta WIP. Pulsa un archivo del commit para revisar el diff en el centro. Escape vuelve al grafo. El botón derecho sobre un commit abre sus acciones. Checkout, worktree y reset se abren en submenús laterales. Hard reset exige escribir el nombre de la rama y se bloquea si sobrescribiría archivos sin seguimiento.
- File View muestra el contenido de la revisión. Edit This File y Edit in VS Code actúan sobre la copia de trabajo. Revert Hunk en un commit exige que el archivo esté limpio y coincida con la revisión.
- Para conflictos de texto elige el contenido actual, entrante o ambos, revisa el resultado, guarda y prepara el archivo. Continue termina el merge. Para conflictos de archivos binarios, eliminados o renombrados utiliza Git.
- Los cambios externos se detectan automáticamente. Ctrl+R permite actualizar manualmente.

- Terminal abre un panel debajo del grafo en Linux. Empieza en la raíz del repositorio, permite varias pestañas y conserva las sesiones al ocultarlo. En Windows el panel interactivo todavía no está disponible.

## GitHub y GitLab

Abre Pull Requests o Issues, elige un remoto y pulsa Load. La aplicación consulta GitHub.com o GitLab.com al pedirlo. Puedes buscar, filtrar, leer comentarios y revisar diferencias de archivos. La lista carga 50 entradas por página antes de separar las incidencias de las solicitudes. La búsqueda solo cubre los resultados cargados. La creación y la publicación de comentarios se hacen en el navegador del proveedor.

Para repositorios privados inicia OpenKran con un token de lectura en la variable de entorno `GH_TOKEN` o `GITLAB_TOKEN`. La aplicación también reconoce `GITHUB_TOKEN` y `GLAB_TOKEN`. Estos valores se usan en memoria para las consultas de revisión. No escribas tokens en la URL del remoto ni en archivos del proyecto. GitLab puede exigir autenticación para leer comentarios públicos. La autenticación SSH/HTTPS para operaciones Git se configura por separado.

## Pruebas

Con Cargo en PATH ejecuta `cargo test --manifest-path src-tauri/Cargo.toml`. Para el grafo y el visor usa `node --test tests/graph.mjs tests/viewer.mjs`. Las instrucciones de prueba de interfaz están en `tests/live.mjs`.

Los iconos de interfaz se distribuyen con la licencia incluida en ui/LUCIDE-LICENSE.
