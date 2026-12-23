# KinoWatch TV

Приложение для Android TV (Android 7.0 и новее), управляется пультом. Внутри —
то же Go-ядро, что и в настольной программе, и нативный плеер Media3.

## Сборка

Нужны JDK 21, Android SDK с NDK и Go. Из корня репозитория:

```bash
export ANDROID_HOME=/путь/к/Android/Sdk
bash scripts/build-android-core.sh
cd android-tv && ./gradlew :app:assembleRelease
```

APK появится в `app/build/outputs/apk/release/`. Он подписан локальным
отладочным ключом: устанавливается вручную, а обновление встанет поверх только
если собрано с тем же ключом.

Отладочная сборка дополнительно содержит x86 — для эмулятора телевизора.
