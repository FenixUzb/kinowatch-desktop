#!/usr/bin/env bash
# Builds the Go engine the Android TV app starts, one binary per CPU type.
# Needs ANDROID_HOME with an NDK installed. Pass ABIs to build only some.
set -euo pipefail
cd "$(dirname "$0")/.."
ndk=$(ls -d "$ANDROID_HOME"/ndk/* | sort -V | tail -1)
tools=$(ls -d "$ndk"/toolchains/llvm/prebuilt/* | head -1)/bin
ext=""; [ -f "$tools/aarch64-linux-android24-clang.cmd" ] && ext=".cmd"
for abi in "${@:-arm64-v8a armeabi-v7a x86}"; do
  for a in $abi; do
    case $a in
      arm64-v8a) arch=arm64 cc=aarch64-linux-android24-clang ;;
      armeabi-v7a) arch=arm cc=armv7a-linux-androideabi24-clang ;;
      x86) arch=386 cc=i686-linux-android24-clang ;;
      *) echo "unknown ABI $a" >&2; exit 1 ;;
    esac
    CGO_ENABLED=1 GOOS=android GOARCH=$arch GOARM=7 CC="$tools/$cc$ext" \
      go build -trimpath -ldflags "-s -w -X main.version=${VERSION:-v1.0.0}" \
      -o "android-tv/app/src/main/jniLibs/$a/libkinowatch.so" ./cmd/kinowatch-tv-core
    echo "built $a"
  done
done
