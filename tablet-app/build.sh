#!/bin/sh
# Builds the wall tablet app with the plain Android command line tools. Needs ANDROID_HOME, a JDK, and your own signing key:
#   keytool -genkeypair -keystore my.keystore -alias app -keyalg RSA -validity 10000
# Keep that key. Android only accepts an update signed with the same one.
set -e
cd "$(dirname "$0")"
B=$ANDROID_HOME/build-tools/34.0.0; P=$ANDROID_HOME/platforms/android-34/android.jar; KEY=${KEYSTORE:?set KEYSTORE to your key file}
A=$PWD/assets; W=$PWD/build; mkdir -p "$W/classes" "$W/gen" "$W/assets"
"$B/aapt2" compile --dir res -o "$W/res.zip"
"$B/aapt2" link -I "$P" --manifest AndroidManifest.xml -o "$W/unsigned.apk" --java "$W/gen" "$W/res.zip" --auto-add-overlay
javac -nowarn -source 8 -target 8 -bootclasspath "$P" -cp "$P" -d "$W/classes" $(find src "$W/gen" -name '*.java')
"$B/d8" --lib "$P" --min-api 26 --output "$W" $(find "$W/classes" -name '*.class')
cd "$W"; cp unsigned.apk app.apk; zip -q -j app.apk classes.dex; cp "$A"/* assets/; zip -q -r app.apk assets
"$B/zipalign" -f 4 app.apk aligned.apk; "$B/apksigner" sign --ks "$KEY" --out windpush.apk aligned.apk; ls -l "$W/windpush.apk"
