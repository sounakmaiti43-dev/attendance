#!/usr/bin/env bash
# Builds a signed, installable APK using only the Android SDK command-line tools.
# Usage: ./build.sh
set -euo pipefail
cd "$(dirname "$0")"

SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
if [ ! -d "$SDK" ]; then
  echo "Android SDK not found. Set ANDROID_HOME." >&2
  exit 1
fi

BUILD_TOOLS="$(ls -d "$SDK"/build-tools/* 2>/dev/null | sort -V | tail -1)"
PLATFORM_JAR="$SDK/platforms/android-35/android.jar"
if [ ! -f "$PLATFORM_JAR" ]; then
  PLATFORM_JAR="$(ls -d "$SDK"/platforms/android-*/ 2>/dev/null | sort -V | tail -1)android.jar"
fi
if [ ! -f "$PLATFORM_JAR" ]; then
  echo "No Android platform (android.jar) found in $SDK/platforms" >&2
  exit 1
fi

OUT="build"
APK="Attendance.apk"
rm -rf "$OUT"
mkdir -p "$OUT/gen" "$OUT/classes" "$OUT/dex"

echo "› Compiling resources"
"$BUILD_TOOLS/aapt2" compile --dir app/src/main/res -o "$OUT/res.zip"

echo "› Linking resources + assets"
"$BUILD_TOOLS/aapt2" link \
  -o "$OUT/unsigned.apk" \
  -I "$PLATFORM_JAR" \
  --manifest app/src/main/AndroidManifest.xml \
  -R "$OUT/res.zip" \
  -A app/src/main/assets \
  --java "$OUT/gen" \
  --auto-add-overlay

echo "› Compiling Java"
javac --release 17 -encoding UTF-8 -classpath "$PLATFORM_JAR" \
  -d "$OUT/classes" \
  $(find app/src/main/java "$OUT/gen" -name '*.java')

echo "› Dexing"
"$BUILD_TOOLS/d8" --release --lib "$PLATFORM_JAR" --min-api 24 \
  --output "$OUT/dex" \
  $(find "$OUT/classes" -name '*.class')
( cd "$OUT/dex" && zip -q "../unsigned.apk" classes.dex )

echo "› Aligning"
"$BUILD_TOOLS/zipalign" -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"

if [ ! -f ".keystore/debug.keystore" ]; then
  echo "› Creating debug keystore"
  mkdir -p .keystore
  keytool -genkeypair -keystore ".keystore/debug.keystore" -storepass android -alias androiddebugkey \
    -keypass android -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Android Debug,O=Android,C=US" >/dev/null 2>&1
fi

echo "› Signing"
"$BUILD_TOOLS/apksigner" sign \
  --ks ".keystore/debug.keystore" \
  --ks-pass pass:android \
  --key-pass pass:android \
  --out "$APK" \
  "$OUT/aligned.apk"

"$BUILD_TOOLS/apksigner" verify "$APK"
rm -f "$APK.idsig"

SIZE="$(du -h "$APK" | cut -f1 | tr -d ' ')"
echo "✓ Built $APK ($SIZE)"
echo "  Install with: $SDK/platform-tools/adb install -r $APK"
