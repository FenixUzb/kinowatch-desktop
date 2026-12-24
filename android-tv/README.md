# KinoWatch для Android

Две версии из одного кода, для Android 7.0 и новее:

- **Телевизор** (`tv`) управляется пультом;
- **Смартфон** (`phone`) управляется касаниями, работает в книжной и альбомной
  ориентации.

Внутри то же Go-ядро, что и в настольной программе, и нативный плеер Media3.
Версии ставятся рядом и не мешают друг другу.

## Сборка

Нужны JDK 21, Android SDK с NDK и Go. Из корня репозитория:

```bash
export ANDROID_HOME=/путь/к/Android/Sdk
bash scripts/build-android-core.sh
cd android-tv && ./gradlew :app:assembleTvRelease :app:assemblePhoneRelease
```

APK появятся в `app/build/outputs/apk/tv/release/` и
`app/build/outputs/apk/phone/release/`. Они подписаны локальным отладочным
ключом: устанавливаются вручную, а обновление встанет поверх, только если
собрано с тем же ключом.

Отладочная сборка дополнительно содержит x86 для эмулятора.

Отличия версий лежат в `app/src/tv` и `app/src/phone`, в коде их разделяет
`BuildConfig.PHONE`.
