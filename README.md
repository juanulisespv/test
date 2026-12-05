# Test por voz con OpenAI

Aplicación local de práctica con Node.js 24 y SQLite integrado. No requiere instalar paquetes npm.

## Inicio

1. Ejecuta `node server.mjs` y abre `http://127.0.0.1:3000`.
2. Para generar audios de OpenAI, copia `.env.example` a `.env`, configura `OPENAI_API_KEY` y reinicia con `node --env-file=.env server.mjs`. La clave solo se usa en el servidor.
3. En **Importar**, selecciona un banco, asigna una materia y un tema y pulsa **Importar**. Elige una materia y un tema en **Práctica** y comienza el test.
4. Responde con los botones o permite el micrófono en un navegador compatible, como Chrome. Puedes decir «la B», «B de Barcelona» o «repite». Tras la corrección, di «sí» para repetir o «no» para avanzar.

Marin de OpenAI es la voz predeterminada, con una instrucción de lectura natural en castellano de España. En **Voz y micrófono** puedes elegir otra voz, cambiar la velocidad o usar la síntesis del navegador. La reproducción de MP3 guardados y la voz del navegador funcionan sin clave. El reconocimiento depende del navegador y puede usar un servicio externo.

## Bancos en UTF-8

TXT con los enunciados numerados, entre dos y cuatro opciones y una solución explícita. El tema elegido al importar se aplica a todas las preguntas del TXT. Puedes incluir una cabecera como «Unidad 7.». También se admiten archivos BAK de texto con el mismo formato.

```text
1. ¿Cuál es la capital de Portugal?
A. Oporto
B. Lisboa
C. Faro
D. Braga
Respuesta correcta: B. Lisboa
```

JSON para mezclar temas o usar enunciados y soluciones multilínea. El tema del formulario se aplica a las preguntas sin campo `topic`. Las claves distinguen entre A, B, C y D. Si el texto de una opción JSON no incluye su letra, la interfaz y la lectura presentan esa letra como etiqueta separada del contenido guardado.

```json
[
  {
    "topic": "Geografía",
    "stem": "¿Cuál es la capital de Portugal?",
    "options": [
      { "key": "A", "text": "Oporto" },
      { "key": "B", "text": "Lisboa" }
    ],
    "key": "B",
    "solution": "Respuesta correcta: B. Lisboa"
  }
]
```

SQLite guarda el archivo UTF-8 original y los campos literales. Se valida el banco completo antes de guardarlo. La corrección compara la opción elegida con la clave importada y muestra la solución original. OpenAI recibe el enunciado y las opciones para sintetizar el audio, y la pronunciación puede variar. El texto y la corrección proceden de SQLite.

## Repasar preguntas falladas

Resultados muestra los aciertos, los fallos y la última respuesta de cada pregunta que hayas contestado. La materia y el tema elegidos en Práctica también filtran esta tabla. El botón **Repasar falladas** empieza por las preguntas con más fallos acumulados y, en caso de empate, prioriza el fallo más reciente. Los ejercicios de repaso se guardan en el mismo historial.

## Mix y Mix repaso

Selecciona IA o Filosofía. **Mix** baraja todas las preguntas de esa materia al crear su cola y manda cada pregunta al final en cuanto se presenta. Los fallos de Mix se incorporan a una cola separada. **Mix repaso** recorre esa cola y solo rota la pregunta tras confirmar una respuesta. Al completar una vuelta se guarda el intento y comienza otra. Al salir puedes retomar la cola desde el navegador o Android.

## Datos persistentes

- `data/test.sqlite` contiene bancos, preguntas, temas, intentos y respuestas. Se guardan las respuestas a medida que se corrigen. El historial incluye intentos incompletos y las estadísticas acumulan todas las respuestas registradas, incluidos los repasos.
- `cache/` contiene los MP3 por modelo, voz, instrucciones y texto. El cambio de velocidad se aplica al reproducir y reutiliza el MP3. Cambiar la voz o el modelo puede generar otro audio y tener coste. Repetir una lectura con la misma configuración usa el archivo guardado.
- El servidor escucha en la interfaz local. Puedes cambiar el puerto con `PORT`.

## Bancos IA y Filosofía

Los bancos de `../Tests_ia` y `../Tests_filo` se cargan con `node server.mjs --import-local-banks`. El comando asigna la materia por carpeta y el tema por unidad, conserva el archivo original en SQLite y evita duplicados al repetir la importación. La unidad 7 de Filosofía procede del archivo `Unidad 07.bak`. Usa un número del 1 al 12 en **Tema del banco** para añadir otras preguntas a esos temas.

## Despliegue privado en Vercel

1. Importa `juanulisespv/test` en Vercel, selecciona la rama `vercel` y mantén la raíz del proyecto. La configuración de Node.js, las rutas y los límites de ejecución están en el repositorio.
2. Conecta una base Turso vacía y un almacén Vercel Blob **privado**. Configura `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` y `BLOB_READ_WRITE_TOKEN` para el despliegue. Añade `OPENAI_API_KEY` y un `APP_PASSWORD` para el acceso web. El usuario para el acceso web se configura con `APP_USERNAME` y por defecto es `estudio`.
3. Desde el Mac, carga las credenciales de almacenamiento en un archivo local ignorado, por ejemplo `.env.vercel`. Tras `npm ci`, ejecuta `node --env-file=.env.vercel migrate-vercel.mjs`. Esto copia los bancos, preguntas, intentos y respuestas con sus identificadores originales y, si hay credenciales de Blob, los MP3 existentes. La migración de la base se puede repetir con la misma copia local. Si la base remota ya contiene otra copia o datos propios, el comando se detiene.
4. Abre la URL HTTPS de Vercel, accede con el usuario configurado y comprueba el historial, la lectura y el micrófono desde el móvil.

Los secretos se configuran en Vercel y en archivos locales ignorados. La base local y la caché se excluyen del despliegue. En la nube, el acceso a la aplicación y sus API requiere autenticación y los MP3 se sirven desde Blob privado. Para la ejecución local todavía basta con `node server.mjs`.
