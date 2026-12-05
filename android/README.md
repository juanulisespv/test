# Test por voz para Android

Versión de prueba instalable para Android 8 o posterior. El APK se firma con una clave local de desarrollo y usa el mismo servidor, usuario, contraseña, bancos, historial y audios de Marin que la app web. El teléfono necesita conexión a internet.

1. Copia `build/test-por-voz.apk` al teléfono y ábrelo desde Archivos para instalarlo.
2. Conecta los cascos Bluetooth. Abre Test por voz y usa las credenciales de la web. El APK no contiene la contraseña ni la guarda de forma permanente.
3. Pulsa **Comenzar test** y concede acceso al micrófono. En Android 12 o superior permite **Dispositivos cercanos** para que la app pueda intentar seleccionar el micrófono Bluetooth. Permite notificaciones si quieres usar el botón **Detener test** desde la notificación.
4. Espera a que se lea la primera pregunta y bloquea la pantalla. Cuando termine la lectura, puedes decir «B de Barcelona», «C de casa» o «repítemelo». Android lee «Correcto» o «Incorrecto» con su sintetizador local y la app pasa a la siguiente.
5. Para terminar, di «detén el test» o usa la notificación o el botón de la app. Cada respuesta confirmada se guarda en el historial web.

El reconocimiento usa el servicio de voz disponible en el teléfono. La compilación, la firma y los comandos se verifican en el Mac. La compatibilidad con el reconocimiento, el bloqueo y el micrófono Bluetooth se comprueba en un dispositivo real.

## Compilación local

Con JDK 17, Android SDK Platform 35 y Android Build Tools 35.0.0 instalados:

```bash
export JAVA_HOME=/ruta/al/jdk-17
export ANDROID_PLATFORM_JAR=/ruta/al/sdk/platforms/android-35/android.jar
export ANDROID_BUILD_TOOLS=/ruta/al/sdk/build-tools/35.0.0
bash android/build.sh
```

El script conserva la clave de firma de desarrollo en `android/build/debug.jks` para poder instalar futuras versiones como actualización.

## Mix y Mix repaso

Elige IA o Filosofía. **Mix** recorre sus temas en orden aleatorio inicial y envía al final cada pregunta presentada. **Mix repaso** reúne los fallos que hayas tenido en Mix y rota las preguntas después de cada respuesta. Las colas se guardan en el servidor y se comparten con el navegador. Di «detén el test» para terminar.
