#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
: "${JAVA_HOME:?Indica la ruta de JDK 17}"
: "${ANDROID_PLATFORM_JAR:?Indica la ruta del android.jar de la plataforma 35}"
: "${ANDROID_BUILD_TOOLS:?Indica el directorio de Android SDK Build Tools 35.0.0}"
export JAVA_HOME
export PATH="$JAVA_HOME/bin:$PATH"

mkdir -p build
work=$(mktemp -d build/package.XXXXXX)
trap 'rm -rf "$work"' EXIT
mkdir "$work/classes" "$work/dex"
tools="$ANDROID_BUILD_TOOLS"

"$tools/aapt2" compile --dir res -o "$work/resources.zip"
"$tools/aapt2" link -I "$ANDROID_PLATFORM_JAR" --manifest AndroidManifest.xml \
  -o "$work/app.apk" "$work/resources.zip"
find src -name '*.java' -print > "$work/sources"
"$JAVA_HOME/bin/javac" --release 8 -encoding UTF-8 -classpath "$ANDROID_PLATFORM_JAR" \
  -d "$work/classes" @"$work/sources"
"$JAVA_HOME/bin/jar" cf "$work/classes.jar" -C "$work/classes" .
"$tools/d8" --min-api 26 --lib "$ANDROID_PLATFORM_JAR" --output "$work/dex" "$work/classes.jar"
(
  cd "$work/dex"
  zip -q ../app.apk classes.dex
)
"$tools/zipalign" -f -p 4 "$work/app.apk" "$work/aligned.apk"
if [[ ! -f build/debug.jks ]]; then
  (umask 077
    "$JAVA_HOME/bin/keytool" -genkeypair -keystore build/debug.jks -storepass android \
      -alias androiddebugkey -keypass android -keyalg RSA -keysize 2048 -validity 3650 \
      -dname 'CN=Test por voz (desarrollo)'
  )
fi
"$tools/apksigner" sign --ks build/debug.jks --ks-pass pass:android --key-pass pass:android \
  --out "$work/test-por-voz.apk" "$work/aligned.apk"
"$tools/apksigner" verify --verbose "$work/test-por-voz.apk"
"$tools/aapt2" dump badging "$work/test-por-voz.apk" | sed -n '1,5p'
mv "$work/test-por-voz.apk" build/test-por-voz.apk
