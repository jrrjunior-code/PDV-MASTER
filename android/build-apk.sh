#!/bin/sh
set -eu
tools="$ANDROID_HOME/build-tools/34.0.0"
platform="$ANDROID_HOME/platforms/android-34/android.jar"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/classes" "$work/dex" /out /signing
"$tools/aapt2" compile --dir app/src/main/res -o "$work/resources.zip"
"$tools/aapt2" link -I "$platform" --manifest app/src/main/AndroidManifest.xml -o "$work/unsigned.apk" "$work/resources.zip"
javac --release 8 -encoding UTF-8 -classpath "$platform" -d "$work/classes" app/src/main/java/br/com/pdvmaster/MainActivity.java
jar cf "$work/classes.jar" -C "$work/classes" .
"$tools/d8" --release --min-api 26 --lib "$platform" --output "$work/dex" "$work/classes.jar"
(cd "$work/dex" && "$tools/aapt" add "$work/unsigned.apk" classes.dex)
"$tools/zipalign" -f 4 "$work/unsigned.apk" "$work/aligned.apk"

umask 077
if [ ! -f /signing/pdv-master.p12 ]; then
    od -An -N24 -tx1 /dev/urandom | tr -d ' \n' > /signing/password
    keytool -genkeypair -alias pdv-master -keyalg RSA -keysize 3072 -validity 9125 \
        -dname 'CN=PDV Master' -storetype PKCS12 -keystore /signing/pdv-master.p12 \
        -storepass:file /signing/password
fi
"$tools/apksigner" sign --ks /signing/pdv-master.p12 --ks-key-alias pdv-master \
    --ks-pass file:/signing/password --out "$work/PDV-Master-Android.apk" "$work/aligned.apk"
"$tools/apksigner" verify --verbose "$work/PDV-Master-Android.apk"
cp "$work/PDV-Master-Android.apk" /out/PDV-Master-Android.apk
