# OpenKran 0.1

Cliente Git personal para Linux. Ejecuta `./openkran` desde esta carpeta para compilar y abrir. Para arrancar sin compilar usa `src-tauri/target/debug/openkran`. Este entorno incluye Rust en .cargo-local y .rustup-local. En otra máquina instala Rust estable, Git, WebKitGTK 4.1 y las dependencias de desarrollo de Tauri 2.

## Uso

Abre solo repositorios de confianza. Git puede ejecutar hooks, filtros y asistentes configurados localmente. Para clonar elige una carpeta vacía y usa una URL SSH o HTTPS sin secretos. Configura previamente las claves o el gestor de credenciales de Git. No hay inicio de sesión integrado.

- Ctrl+O abre una carpeta. Ctrl+F filtra los commits cargados. Ctrl+R actualiza.
- Selecciona un commit para ver sus archivos. Pulsa un archivo para ver el diff. Rama parte del commit seleccionado o de HEAD en la vista Cambios.
- Usa + y − para preparar o retirar archivos. Ctrl+Enter confirma desde el mensaje. El commit incluye todo el índice.
- Pull solo admite avance rápido. Push publica la rama actual y establece el remoto de seguimiento. Stash incluye archivos nuevos.
- Resuelve los conflictos y operaciones interrumpidas con Git antes de continuar. Usa Actualizar después de cambios externos.

## Pruebas 

Con Cargo en PATH ejecuta `cargo test --manifest-path src-tauri/Cargo.toml`. Para el grafo usa `node --test tests/graph.mjs` con Node 26.

Los iconos de interfaz se distribuyen con la licencia incluida en ui/LUCIDE-LICENSE.
