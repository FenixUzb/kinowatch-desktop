import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

export type Lang = "en" | "ru";

// Russian translations keyed by the English source string. Missing keys fall
// back to English, so the app always renders. Use {name} placeholders for
// interpolation via t(key, { name: value }).
const RU: Record<string, string> = {
  // Brand / nav
  downloader: "загрузчик",
  Download: "Загрузка",
  "Download movie": "Скачать фильм",
  Queue: "Очередь",
  "Offline library": "Офлайн библиотека",
  Doctor: "Доктор",
  Settings: "Настройки",
  Profile: "Профиль",
  Live: "В сети",
  "Reconnecting…": "Переподключение…",
  "App connected": "Приложение подключено",
  "Reconnecting to app…": "Переподключение к приложению…",
  "Signed in": "Вы вошли",
  "Sign in": "Войти",
  "in Profile": "в Профиль",
  "Sign in in Profile": "Войти — в Профиль",
  "Install in Settings": "Установить в Настройках",
  "ffmpeg missing — install it in Settings": "ffmpeg не найден — установите в Настройках",
  "Expand sidebar": "Развернуть панель",
  "Collapse sidebar": "Свернуть панель",
  "{n} days left": "осталось {n} дн.",
  "No subscription": "Нет подписки",
  "Extra servers": "Доп. серверы",
  "Add server": "Добавить сервер",
  "No extra servers configured yet.": "Дополнительные серверы пока не добавлены.",
  "Add Stremio addons, your Jellyfin server, or web URL templates. Direct streams play inside the built-in player for any title and for missing series parts.":
    "Подключите Stremio-аддоны, свой сервер Jellyfin или внешние веб-шаблоны — потоки воспроизводятся прямо во встроенном плеере для любого тайтла и карточек «Нет в каталоге».",
  "Checking subscription…": "Проверка подписки…",
  "Can't reach kino.watch": "Нет связи с kino.watch",
  "ffmpeg ready": "ffmpeg готов",
  "ffmpeg missing": "ffmpeg не найден",
  connected: "подключено",
  reconnecting: "переподключение",

  // Auth gate / panel
  "kino.watch downloader": "kino.watch загрузчик",
  "Sign in to kino.watch to continue": "Войдите в kino.watch, чтобы продолжить",
  "kino.watch authentication": "Авторизация kino.watch",
  Logout: "Выйти",
  "Credentials saved": "Данные сохранены",
  "Login failed": "Не удалось войти",
  "Logged out": "Вы вышли",
  "Logout failed": "Не удалось выйти",

  // Download page (advanced — reached from the Queue; Catalog is the main flow)
  "Advanced download": "Продвинутая загрузка",
  "Download by a kino.watch link": "Загрузка по ссылке kino.watch",
  "Paste a kino.watch link to download it directly. The Catalog is the main way to find titles.":
    "Вставьте ссылку kino.watch, чтобы скачать напрямую. Основной способ искать тайтлы — Каталог.",
  "kino.watch link": "Ссылка kino.watch",
  Preview: "Предпросмотр",
  Quality: "Качество",
  "Auto (highest)": "Авто (макс.)",
  "Output folder": "Папка загрузки",
  "Choose…": "Выбрать…",
  "Advanced options": "Дополнительно",
  Container: "Контейнер",
  "MKV (best multi-audio)": "MKV (лучшее для много-аудио)",
  "Audio tracks": "Аудиодорожки",
  'e.g. "anilibria,!jpn" — patterns; "!"=exclude': 'напр. "anilibria,!jpn" — шаблоны; "!"=исключить',
  all: "все",
  Seasons: "Сезоны",
  "e.g. 1,3-5 — or use the browser below": "напр. 1,3-5 — или отметьте ниже",
  Episodes: "Эпизоды",
  "e.g. 1,3-5": "напр. 1,3-5",
  Proxy: "Прокси",
  "http / https / socks5": "http / https / socks5",
  "Interactive audio menu": "Интерактивный выбор аудио",
  "Pick tracks before downloading": "Выбрать дорожки перед загрузкой",
  "Force re-download": "Перекачать заново",
  "Ignore completed state": "Игнорировать «уже скачано»",
  "Extra ffmpeg args": "Доп. аргументы ffmpeg",
  'advanced — e.g. "-c:v libx265 -crf 28"': 'продвинутое — напр. "-c:v libx265 -crf 28"',
  "Leave empty to use saved credentials": "Пусто — использовать сохранённые данные",
  "Start download": "Начать загрузку",
  "ffmpeg not detected — required to download": "ffmpeg не найден — нужен для загрузки",
  "Enter a kino.watch URL first": "Сначала введите ссылку kino.watch",
  "Preview failed": "Не удалось получить предпросмотр",
  'Resolved “{title}” · {n} episodes': "Найдено «{title}» · эпизодов: {n}",
  "Added to the queue": "Добавлено в очередь",
  "In the queue — open": "В очереди — открыть",
  "Already downloaded — open": "Уже скачано — открыть",
  "In the queue": "В очереди",
  "Open the queue": "Открыть очередь",
  "{n} already in the queue": "{n} уже в очереди",
  // Verbatim from the server: the duplicate guard in handleCreateJob.
  "already in the queue": "уже в очереди",
  "Failed to start": "Не удалось запустить",
  "ffmpeg not found — install it to download": "ffmpeg не найден — установите его для загрузки",

  // VPN / timeout reminder
  "kino.watch is often unavailable without a VPN. If requests hang or time out, enable a VPN or set a proxy below.":
    "kino.watch часто недоступен без VPN. Если запросы зависают или истекает таймаут — включите VPN или укажите прокси ниже.",
  "Request timed out — kino.watch may be unreachable without a VPN. Enable a VPN or set a proxy, then retry.":
    "Истёк таймаут — kino.watch может быть недоступен без VPN. Включите VPN или укажите прокси и повторите.",
  "Sign in to kino.watch (Profile) to resolve and download titles.":
    "Войдите в kino.watch (Профиль), чтобы распознавать ссылки и качать тайтлы.",

  // Series browser
  "{n} episodes": "эпизодов: {n}",
  "{n} to download": "к загрузке: {n}",
  "{n} done": "готово: {n}",
  "Season {n}": "Сезон {n}",
  "{n} ep": "{n} эп.",
  "{n} done ": "{n} готово",
  "Episode {n}": "Эпизод {n}",
  queued: "в очереди",
  skip: "пропуск",
  done: "готово",

  // Queue
  "{n} active · {m} finished": "{n} активных · {m} завершённых",
  "Clear finished": "Очистить завершённые",
  "No downloads yet": "Пока нет загрузок",
  "Start a download and live progress for every episode shows up here.":
    "Запустите загрузку — живой прогресс по каждому эпизоду появится здесь.",
  Finished: "Завершённые",
  "Cleared {n} finished jobs": "Очищено завершённых: {n}",

  // Job card / statuses
  Queued: "В очереди",
  Resolving: "Получение",
  Downloading: "Загрузка",
  Completed: "Готово",
  Failed: "Ошибка",
  Canceled: "Отменено",
  Paused: "На паузе",
  "dry-run": "проверка",
  "{done}/{total} episodes": "{done}/{total} эпизодов",
  "Resolving source…": "Получение источника…",
  "Preparing…": "Подготовка…",
  "{ok} ok · {failed} failed · {skipped} skipped": "{ok} ок · {failed} ошибок · {skipped} пропущено",
  "{n} of {m} episodes failed": "не удалось скачать эпизодов: {n} из {m}",
  "Episodes ({n})": "Эпизоды ({n})",
  Log: "Лог",
  Remove: "Удалить",
  Retry: "Повторить",
  Resume: "Продолжить",
  paused: "на паузе",
  "Pause this episode — hold it in the queue": "Поставить серию на паузу — удержать в очереди",
  "Resume this episode": "Продолжить эту серию",
  "{ep} paused": "{ep} на паузе",
  "{ep} resumed": "{ep} продолжается",
  "{ep} canceled — the rest keep downloading": "{ep} отменена — остальные качаются дальше",
  "Remove this job and delete the {size} it already downloaded? This cannot be undone.":
    "Удалить задание и стереть уже скачанные {size}? Отменить будет нельзя.",
  "This job holds {size} of partly downloaded data, but another job is still using it — the files stay on disk. Remove the card?":
    "Задание держит {size} недокачанных данных, но их использует другое задание — файлы останутся на диске. Убрать карточку?",
  "Cancel this episode — the rest keep downloading": "Отменить эту серию — остальные продолжат качаться",
  "Paused — progress is kept": "Пауза — прогресс сохранён",
  "Resuming — continuing where it stopped…": "Продолжаю с места остановки…",
  "Retrying — re-downloading what failed…": "Повтор — докачиваю то, что не удалось…",
  "Retrying {ep} — re-downloading…": "Повтор {ep} — докачиваю…",
  "Retry this episode now — without waiting for the rest": "Повторить эту серию сейчас — не дожидаясь остальных",
  Next: "Раньше",
  Prioritize: "В начало",
  "Download this episode next": "Скачать эту серию следующей",
  "{ep} moved to the front — downloading next": "{ep} — в начало очереди, качаю следующей",
  "Moved to the front of the queue": "Перемещено в начало очереди",
  "Stopping job…": "Останавливаю…",
  "retrying (attempt {n})": "повтор (попытка {n})",
  "Estimated size — refines as it downloads (HLS has no fixed total)":
    "Оценка размера — уточняется по мере загрузки (у HLS нет фиксированного итога)",

  "Select episodes missing the selected quality or voiceover": "Выбрать серии без нужного качества или озвучки",
  "Voiceover not recorded": "Озвучка не указана",
  "{n} of {m} downloaded episodes match the selected quality and voiceover":
    "Выбранным качеству и озвучке соответствуют {n} из {m} скачанных серий",

  // Library
  "Downloads found in your output folders": "Загрузки из ваших папок",
  Rescan: "Пересканировать",
  "Scanning your folders…": "Сканирую папки…",
  "Nothing downloaded yet": "Пока ничего не скачано",
  "Nothing matches the filters": "Ничего не найдено по фильтрам",
  "{n} missing": "нет файлов: {n}",
  "File missing": "Файл не найден",
  "{n} seasons": "сезонов: {n}",
  "Scan failed": "Сканирование не удалось",
  Movie: "Фильм",
  Serial: "Сериал",
  "On disk": "На диске",
  "{n} in the queue · {m} on disk": "{n} в очереди · {m} на диске",
  "Show actions": "Показать действия",
  "Search by title or genre…": "Поиск по названию или жанру…",
  "Clear search": "Очистить поиск",
  "{n} found": "найдено: {n}",
  "Show only this genre": "Показать только этот жанр",
  "List view": "Списком",
  "Tiles view": "Плиткой",
  "All genres": "Все жанры",
  "Recently added": "Сначала новые",
  "Name (A–Z)": "Название (А–Я)",
  "Largest first": "Сначала большие",

  // Doctor
  "Verify downloaded files against the state file and repair inconsistencies.":
    "Сверка скачанных файлов со state-файлом и восстановление целостности.",
  "Folder to check": "Папка для проверки",
  Repair: "Восстановить",
  "Remove broken entries & files": "Удалить битые записи и файлы",
  "Unfinished downloads are using this folder ({n}) — repair and cleanup are off.":
    "Папку занимают незавершённые загрузки ({n}) — починка и очистка выключены.",
  "Their temp files hold what's already downloaded — cleanup would wipe that progress. Finish or cancel them, or just check the folder without repairing.":
    "Во временных файлах лежит уже скачанное: очистка сотрёт прогресс. Завершите или отмените загрузку — либо просто проверьте папку без починки.",
  "Nothing was changed: downloads in progress are using this folder.":
    "Ничего не изменено: эту папку занимают незавершённые загрузки.",
  "Clean .tmp": "Очистить .tmp",
  "Delete orphan temp files": "Удалить осиротевшие temp-файлы",
  "Run doctor": "Запустить доктор",
  "In state": "В state",
  Healthy: "Целых",
  Issues: "Проблемы",
  "Series:": "Сериал:",
  "All files are consistent with the state file.": "Все файлы соответствуют state-файлу.",
  "State repaired — run the download again to re-fetch affected episodes.":
    "State восстановлен — запустите загрузку снова, чтобы перекачать затронутые эпизоды.",
  "State repaired": "State восстановлен",
  "All files consistent": "Все файлы целы",
  "{n} issue(s) found": "найдено проблем: {n}",
  "Doctor failed": "Доктор завершился с ошибкой",
  "Missing file": "Файл отсутствует",
  Truncated: "Обрезан",
  "Size mismatch": "Размер не совпал",
  "Incomplete record": "Неполная запись",
  "Orphan .tmp": "Осиротевший .tmp",

  // Settings
  "Check downloads": "Проверка загрузок",
  "Find missing or broken files and clean up leftovers.":
    "Найти пропавшие и битые файлы, убрать остатки.",
  "Interface language": "Язык интерфейса",
  "Applies to this browser.": "Применяется в этом браузере.",
  "Update available": "Доступно обновление",
  "Defaults applied to every new download.": "Значения по умолчанию для новых загрузок.",
  "Default output folder": "Папка загрузки по умолчанию",
  "Default quality": "Качество по умолчанию",
  "Extra library folders": "Доп. папки библиотеки",
  "Scanned in addition to the output folder.": "Сканируются вдобавок к папке загрузки.",
  Add: "Добавить",
  "None added.": "Не добавлены.",
  System: "Система",
  "not found on PATH": "не найден в PATH",
  "Save settings": "Сохранить настройки",
  "Settings saved": "Настройки сохранены",
  "Save failed": "Не удалось сохранить",
  "Changes are saved automatically.": "Изменения сохраняются автоматически.",
  "Saving…": "Сохранение…",
  Saved: "Сохранено",

  // Audio menu
  "Choose audio tracks": "Выбор аудиодорожек",
  "Pick which dubs/languages to keep. Your choice is generalized across episodes, so a dub missing from some episode falls back to the same language. No choice within the timer keeps every track.":
    "Выберите озвучки/языки. Выбор обобщается на все серии: если озвучки нет в какой-то серии — берётся другая на том же языке. Без выбора за таймер останутся все дорожки.",
  "Keep all": "Оставить все",
  "Download selected ({n})": "Скачать выбранные ({n})",
  "Failed to submit selection": "Не удалось отправить выбор",
  "{n} of {m} selected": "выбрано {n} из {m}",
  "Select all": "Выбрать все",
  "Deselect all": "Снять все",
  "Only missing": "Недостающие",
  "Select only episodes not yet downloaded": "Выбрать только ещё не скачанные серии",
  Downloaded: "Скачано",
  "Downloaded · {details}": "Скачано · {details}",
  "voiceover substituted": "озвучка заменена",
  "Your last voiceover isn't available here — pick another.":
    "Прошлой озвучки здесь нет — выберите другую.",
  "Only this": "Только эту",
  "Start download ({n})": "Скачать ({n})",
  "Toggle season": "Выбрать сезон",
  "Select episode {key}": "Выбрать серию {key}",
  "Play {key}": "Смотреть {key}",
  "Click an episode to play it · tick the box to pick it for batch download (Shift — a range, Ctrl+click on a row — toggle)":
    "Клик по серии — смотреть · галочка слева — выбрать для пакетной загрузки (Shift — диапазон, Ctrl+клик по строке — выбрать)",
  "Install ffmpeg": "Установить ffmpeg",
  "Installing ffmpeg…": "Установка ffmpeg…",
  "ffmpeg installed.": "ffmpeg установлен.",
  "ffmpeg install failed": "Не удалось установить ffmpeg",
  "Downloading a static build — this can take a minute.":
    "Скачивается статичная сборка — это может занять минуту.",
  "Software update": "Обновление",
  "Current version": "Текущая версия",
  "A new version is available": "Доступна новая версия",
  "Update {v}": "Обновить {v}",
  "Update": "Обновить",
  "New version {v} available": "Доступна новая версия {v}",
  "Release notes": "Список изменений",
  "Update & restart": "Обновить и перезапустить",
  "Updating…": "Обновление…",
  "Check for updates": "Проверить обновления",
  "You're on the latest version.": "У вас последняя версия.",
  "Update failed": "Не удалось обновить",
  "Updating to {v} — the app will restart and this tab will reconnect.":
    "Обновление до {v} — приложение перезапустится, и эта вкладка переподключится.",
  "Delete": "Удалить",
  "Delete failed": "Не удалось удалить",
  "Deleted “{title}”": "Удалено «{title}»",
  "Delete “{title}” and everything the app downloaded for it? Your own files in the folder stay. This cannot be undone.":
    "Удалить «{title}» и всё, что для него скачало приложение? Ваши файлы в этой папке останутся. Это нельзя отменить.",
  "Files that are not from the app were kept: {n}": "Оставлено файлов, скачанных не приложением: {n}",
  "Delete this episode from disk": "Удалить эту серию с диска",
  "Deleted {label}": "Удалено {label}",
  "Delete episode {label} from disk? This frees its space and cannot be undone.":
    "Удалить серию {label} с диска? Это освободит место и необратимо.",

  // Dir picker
  "Choose a folder": "Выбор папки",
  "Season {n} voiceovers": "Озвучки сезона {n}",
  "{n} episodes selected": "серий выбрано: {n}",
  "Seasons with this voiceover: {n}": "Сезонов с этой озвучкой: {n}",
  "Select for other seasons ({n})": "Выбрать в остальных ({n})",
  "Use “{voiceover}” for {n} more seasons": "Выбрать «{voiceover}» в остальных сезонах ({n})",
  "Voiceover choices apply only to their season.": "Выбор озвучки применяется только к её сезону.",
  "Choose a voiceover for this season.": "Выберите озвучку для этого сезона.",
  "This voiceover is missing from some selected episodes. Choose another or deselect those episodes.": "В части выбранных серий этой озвучки нет. Выберите другую или снимите эти серии.",
  "Preview to choose episodes and season voiceovers.": "Нажмите «Предпросмотр», чтобы выбрать серии и озвучки по сезонам.",
  "Preview this link before downloading.": "Сначала загрузите предпросмотр этой ссылки.",
  "Folder path": "Путь к папке",
  "Go to folder": "Перейти",
  "Parent folder": "Родительская папка",
  "Files download into this folder.": "Файлы скачиваются в эту папку.",
  "Use this folder": "Выбрать эту папку",
  "No sub-folders here.": "Здесь нет подпапок.",

  // Misc
  Cancel: "Отмена",
  started: "начато",
  created: "создано",

  // Time
  "just now": "только что",
  "{n}m ago": "{n} мин назад",
  "{n}h ago": "{n} ч назад",
  "{n}d ago": "{n} дн назад",
  "{n}s": "{n} с",
  "{m}m {s}s": "{m} м {s} с",
  "{h}h {m}m": "{h} ч {m} м",
  "{m}m": "{m} м",
  ETA: "Осталось",

  // Library file actions
  Open: "Открыть",
  "Open folder": "Открыть папку",
  Folder: "Папка",
  "Reveal in folder": "Показать в папке",
  "Opening…": "Открываю…",
  "Could not open": "Не удалось открыть",
  "File not found": "Файл не найден",

  // Profile page + kino.watch API login
  "Your kino.watch account and subscription.": "Ваш аккаунт kino.watch и подписка.",
  "Subscription ends": "Подписка до",
  "kino.watch account": "Аккаунт kino.watch",
  "Not signed in": "Вы не вошли",
  "kino.watch account (API)": "Аккаунт kino.watch (API)",
  "Sign in once with a device code to search the catalog, preview voiceovers, and download titles.":
    "Войдите один раз по коду устройства — поиск по каталогу, выбор озвучки и загрузка.",
  "Signed in to kino.watch": "Вы вошли в kino.watch",
  "Open the link and enter this code:": "Откройте ссылку и введите код:",
  "Waiting for confirmation…": "Ожидание подтверждения…",
  "Sign in to kino.watch": "Войти в kino.watch",
  "Enter the code on kino.watch/device to finish signing in":
    "Введите код на kino.watch/device, чтобы завершить вход",

  // Catalog (Discover)
  Catalog: "Каталог",
  "Search films and series on kino.watch…": "Поиск фильмов и сериалов на kino.watch…",
  "Showing title matches. Clear the search to browse by category, genre and filters.":
    "Показаны совпадения по названию. Очистите поиск, чтобы фильтровать по категории, жанру и параметрам.",
  Popular: "Популярное",
  Hot: "Горячее",
  Fresh: "Новое",
  Collections: "Подборки",
  Search: "Поиск",
  All: "Все",
  Movies: "Фильмы",
  Series: "Сериалы",
  "Nothing found.": "Ничего не найдено.",
  "Load more": "Показать ещё",
  "Catalog request failed": "Не удалось загрузить каталог",
  "Couldn't reach kino.watch": "Не удалось подключиться к kino.watch",
  "If kino.watch is blocked in your region, enable a VPN (or set a proxy in Settings), then try again.":
    "Если kino.watch заблокирован в вашем регионе, включите VPN (или укажите прокси в Настройках) и повторите.",
  "Sign in to kino.watch to browse the catalog": "Войдите в kino.watch, чтобы открыть каталог",
  "The catalog, search, voiceovers and one-click downloads use the official kino.watch API. Sign in once in Profile.":
    "Каталог, поиск, озвучки и загрузка в один клик работают через официальное API kino.watch. Войдите один раз в Профиль.",
  "Go to Profile": "Перейти в Профиль",
  "Go to Settings": "Перейти в Настройки",

  // Title detail
  "Loading…": "Загрузка…",
  Title: "Тайтл",
  min: "мин",
  "TV series": "Сериал",
  "up to {q}": "до {q}",
  "{n} of {m} downloaded": "скачано {n} из {m}",
  "Show more": "Показать полностью",
  "Show less": "Свернуть",
  Voiceover: "Озвучка",
  Dubbing: "Дубляж",
  "Multi-voice translation": "Многоголосый перевод",
  "Two-voice translation": "Двухголосый перевод",
  "Author's translation": "Авторский перевод",
  "Single-voice translation": "Одноголосый перевод",
  "Original soundtrack": "Оригинал",
  Commentary: "Комментарии",
  "Other tracks": "Другие дорожки",
  "Choose a voiceover": "Выберите озвучку",
  "(all tracks)": "(все дорожки)",
  "(all selected)": "(выбраны все)",
  "(none)": "(ничего)",
  "Select at least one voiceover": "Выберите хотя бы одну озвучку",
  "({n} selected)": "(выбрано: {n})",
  "Voiceover list appears after sign-in / for available titles.":
    "Список озвучек появляется после входа / для доступных тайтлов.",
  "Download ({n})": "Скачать ({n})",
  "Select at least one episode": "Выберите хотя бы один эпизод",
  Similar: "Похожее",
  "From the same series": "Из этой серии",
  "by year of release": "по годам выхода",
  "You are here": "Вы здесь",
  "Next part": "Следующая",
  "not in the catalog": "нет в каталоге",
  "Next in the series": "Следующая часть серии",

  // Catalog v2 — filter, collections, history
  History: "История",
  "I'm watching": "Я смотрю",
  Bookmarks: "Закладки",
  "{n} titles": "{n} тайтлов",

  // Collections, I'm watching, Bookmarks and History — each its own page in the
  // sidebar now, instead of a chip inside the Catalog.
  "Search kino.watch by title, or narrow the whole library down by category, genre and rating.":
    "Ищите на kino.watch по названию — или сужайте всю библиотеку по категории, жанру и рейтингу.",
  Collection: "Подборка",
  "kino.watch's own curated lists — open one and download straight from it.":
    "Готовые подборки kino.watch — откройте любую и качайте прямо из неё.",
  "Sign in to kino.watch to browse collections": "Войдите в kino.watch, чтобы смотреть подборки",
  "No collections found": "Подборок не нашлось",
  "This collection is empty": "В этой подборке пусто",
  "Series and films you're part-way through, plus the shows you follow.":
    "Сериалы и фильмы, которые вы не досмотрели, и шоу, на которые подписаны.",
  "Sign in to kino.watch to see what you're watching": "Войдите в kino.watch, чтобы увидеть, что вы смотрите",
  "Nothing in progress": "Ничего не начато",
  "Start something on kino.watch and it waits for you here until you finish it.":
    "Начните что-нибудь на kino.watch — оно будет ждать вас здесь, пока не досмотрите.",
  "No subscriptions yet": "Подписок пока нет",
  "Series you subscribe to on kino.watch are listed here.":
    "Сериалы, на которые вы подписались на kino.watch, появятся здесь.",
  "Your kino.watch bookmark folders — open one and download straight from it.":
    "Ваши папки закладок на kino.watch — откройте любую и качайте прямо из неё.",
  "Everything you've watched on kino.watch, newest first — open a title to download it.":
    "Всё, что вы смотрели на kino.watch, начиная с последнего — откройте тайтл, чтобы скачать.",
  "Sign in to kino.watch to see your bookmarks": "Войдите в kino.watch, чтобы увидеть закладки",
  "Sign in to kino.watch to see your watch history": "Войдите в kino.watch, чтобы увидеть историю просмотров",
  "No bookmarks yet": "Закладок пока нет",
  "Folders you create on kino.watch show up here, ready to download from.":
    "Папки, созданные на kino.watch, появятся здесь — сразу готовые к загрузке.",
  "This folder is empty": "В этой папке пусто",
  "Nothing watched yet": "Вы ещё ничего не смотрели",
  "Titles you play on kino.watch — here or anywhere else — show up on this page.":
    "Тайтлы, которые вы включаете на kino.watch — здесь или где угодно — появятся на этой странице.",
  Clear: "Очистить",
  New: "Новые",
  "Most watched": "Просматриваемые",
  Categories: "Категории",
  Subscriptions: "Подписки",
  Filter: "Фильтр",
  Type: "Тип",
  Genre: "Жанр",
  Country: "Страна",
  Sort: "Сортировка",
  Any: "Любой",
  "4K": "4K",
  Concerts: "Концерты",
  Documentary: "Документальное",
  "TV shows": "ТВ-шоу",
  // Catalog categories (kino.watch's category sidebar) + their genre row
  Anime: "Аниме",
  Documentaries: "Докуфильмы",
  Docuseries: "Докусериалы",
  Sport: "Спорт",
  Genres: "Жанры",
  "By update": "По обновлению",
  "By rating": "По рейтингу",
  "By views": "По просмотрам",
  "By watchers": "По зрителям",
  // "What's new" — kino.watch's own charts, on their own page
  "What's new": "Новинки",
  "kino.watch's own charts. To browse by genre, rating and year, use the Catalog.":
    "Готовые топы kino.watch. Чтобы фильтровать по жанру, рейтингу и году, откройте Каталог.",
  "Sign in to kino.watch to see what's new": "Войдите в kino.watch, чтобы смотреть новинки",
  "This chart is empty right now": "В этом топе сейчас пусто",
  "Your content filters hide everything here": "Всё в этом топе скрыто вашими фильтрами",
  "IMDb rating": "Рейтинг IMDb",
  Year: "Год",
  "Release year": "Год выхода",
  "Kinopoisk rating": "Рейтинг Кинопоиска",
  "AC3 sound": "Звук AC3",
  "With subtitles": "С субтитрами",
  "Reset filters": "Сбросить фильтры",
  // Catalog filter panel — active-condition chips, country combobox, presets
  "Remove filter": "Убрать фильтр",
  from: "от",
  to: "до",
  Minimum: "минимум",
  Maximum: "максимум",
  "All countries": "Все страны",
  "Search country…": "Поиск страны…",
  "Sound & subtitles": "Звук и субтитры",
  Subtitles: "Субтитры",
  KP: "КП",
  "Last 2 years": "Последние 2 года",
  "2020s": "2020-е",
  "2010s": "2010-е",
  "2000s": "2000-е",
  "1990s": "1990-е",
  Director: "Режиссёр",
  Cast: "В ролях",
  "Open card": "Открыть карточку",
  "Season {s}. Episode {e}": "Сезон {s}. Эпизод {e}",
  Watched: "Просмотрено",

  // Player
  Watch: "Смотреть",
  Player: "Плеер",
  Close: "Закрыть",
  "Your browser can’t play HLS video.": "Ваш браузер не умеет воспроизводить HLS-видео.",
  "Failed to load stream": "Не удалось загрузить поток",
  "Playback error — try reopening.": "Ошибка воспроизведения — откройте заново.",
  "Previous episode": "Предыдущая серия",
  "Next episode": "Следующая серия",
  "Back {n}s": "Назад {n} с",
  "Forward {n}s": "Вперёд {n} с",
  "Audio track": "Аудиодорожка",
  Auto: "Авто",
  Play: "Воспроизвести",
  Pause: "Пауза",
  Mute: "Без звука",
  Unmute: "Включить звук",
  Seek: "Перемотка",
  Volume: "Громкость",
  Fullscreen: "На весь экран",
  "Exit fullscreen": "Выйти из полноэкранного",
  "Continue watching?": "Продолжить просмотр?",
  "You stopped at {time}": "Вы остановились на {time}",
  "Continue from {time}": "Продолжить с {time}",
  "Start over": "Сначала",
  "Some partial download files could not be deleted — check the download folder":
    "Часть временных файлов не удалось удалить — проверьте папку загрузок",
  "Couldn't scan your folders": "Не удалось просканировать папки",
  "Finished downloads": "Завершённые загрузки",
  "Unknown quality": "Разрешение не указано",
  "Play {episode} · {quality}": "Воспроизвести {episode} · {quality}",
  "Delete {episode} from disk": "Удалить {episode} с диска",
  "Delete all versions of this episode": "Удалить все версии этой серии",
  "{n} files": "{n} файлов",
  "Not enough disk space. Free space in the download folder, then retry.":
    "Недостаточно места на диске. Освободите место в папке загрузки и повторите попытку.",

  // Work folder & Doctor work folder
  "Work folder (optional)": "Рабочая папка (необязательно)",
  "Empty = next to the final file": "Пусто — рядом с итоговым файлом",
  "Intermediate files (.ts, .tmp, segments) live here while a download runs; finished files move atomically into the output folder. Keeps media servers and TVs from scanning partial downloads.":
    "Промежуточные файлы (.ts, .tmp, сегменты) пишутся сюда во время загрузки; готовый файл переносится атомарно в папку загрузки. Медиасервер и телевизор не увидят недокачанные файлы.",
  "Clear work folder": "Очистить рабочую папку",
  "Delete orphan temp files and empty the work folder":
    "Удалить осиротевшие temp-файлы и очистить рабочую папку",
  "Work folder skipped — a download is using it.":
    "Рабочая папка пропущена — её использует активная загрузка.",
  "Work folder cleaned: {n} item(s), {size} freed":
    "Рабочая папка очищена: удалено {n}, освобождено {size}",
  "Work folder holds {n} leftover item(s), {size}. Enable “Clean .tmp” to remove them.":
    "В рабочей папке осталось объектов: {n} ({size}). Включите «Очистить .tmp», чтобы удалить их.",
  "Work folder is empty.": "Рабочая папка пуста.",

  // Series follow / watcher
  Follow: "Следить",
  Following: "Отслеживается",
  "Following ({n})": "Отслеживаемые ({n})",
  "Check now": "Проверить",
  "Pause checks": "Приостановить проверки",
  "Resume checks": "Возобновить проверки",
  "Stop following": "Перестать следить",
  "all seasons": "все сезоны",
  checked: "проверено",
  "not checked yet": "ещё не проверялось",
  "Checking for new episodes…": "Проверяю новые серии…",
  "{n} new episodes queued": "новых серий в очереди: {n}",
  "No new episodes yet": "Новых серий пока нет",
  "No longer following {title}": "Больше не слежу за «{title}»",
  "Following — {n} episodes queued": "Слежу — серий в очереди: {n}",
  "Following — new episodes will be downloaded automatically":
    "Слежу — новые серии будут скачиваться автоматически",
  "New episodes are downloaded automatically with the settings each series was followed with.":
    "Новые серии скачиваются автоматически с теми настройками, с которыми вы включили слежение.",
  "Stop downloading new episodes of this series automatically":
    "Перестать автоматически скачивать новые серии этого сериала",
  "Download new episodes of the selected seasons as they appear on kino.watch":
    "Автоматически скачивать новые серии выбранных сезонов по мере выхода на kino.watch",
  "Check followed series every (min)": "Проверять отслеживаемые сериалы каждые (мин)",
  "How often kino.watch is asked whether a followed series has new episodes. 15 minutes to 24 hours.":
    "Как часто проверять выход новых серий у отслеживаемых сериалов (от 15 минут до 24 часов).",

  // Theme
  Theme: "Тема",
  Appearance: "Оформление",
  "Follows system theme or stays pinned across devices.":
    "Следует системной теме или фиксируется вручную.",
  "Follow the system": "Как в системе",
  Day: "День",
  Night: "Ночь",

  // SSD protection, clean naming, notifications, autostart, phone Wi-Fi control, disk space
  "Free space: {free} of {total}": "Свободно на диске: {free} из {total}",
  "low disk space": "мало свободного места",
  "Free: {free}": "Свободно: {free}",
  "SSD protection & file naming": "Защита SSD и именование файлов",
  "RAM buffer while downloading": "RAM-буфер при скачивании",
  "Downloads segments in RAM so each episode writes to disk only once instead of 3 times. Spills to disk automatically once the limit is reached. Online playback already stays in RAM.":
    "Скачивает сегменты в оперативную память, поэтому каждая серия пишется на SSD всего 1 раз вместо 3. Когда лимит заканчивается, остальное автоматически идёт на диск. Онлайн-просмотр уже работает только через ОЗУ.",
  "RAM buffer limit (MB)": "Лимит RAM-буфера (МБ)",
  "256–16384 MB for all downloads together. 2048 MB (2 GB) is enough for 1080p episodes; increase for 4K movies.":
    "От 256 до 16384 МБ на все загрузки вместе. 2048 МБ (2 ГБ) хватает для серий в 1080p; увеличьте для 4K-фильмов.",
  "TV-friendly file naming": "Удобное именование файлов для ТВ",
  "Saves clean folders and names for TVs & DLNA: “Title (Year) [1080p].mkv” and “Season 01/S01E01 - Episode [1080p].mkv” without internal IDs.":
    "Чистые папки и имена для телевизора и DLNA: «Название (Год) [1080p].mkv» и «Season 01/S01E01 - Название [1080p].mkv» без служебных [kp-ID].",
  "Save external subtitles (.srt)": "Сохранять внешние субтитры (.srt)",
  "Exports downloaded subtitles as standalone .srt files next to the video so Smart TVs can pick them up automatically.":
    "Дополнительно сохраняет субтитры отдельным файлом .srt рядом с видео, чтобы телевизор мог подхватить их автоматически.",
  "Notifications & autostart": "Уведомления и автозапуск",
  "Desktop notifications": "Уведомления Windows",
  "Show a native notification when a download finishes or a followed series gets new episodes.":
    "Показывать системное уведомление при завершении загрузки и при выходе новых серий отслеживаемых сериалов.",
  "Start with Windows": "Запускать вместе с Windows",
  "Launch quietly in the system tray at sign-in so followed series are checked automatically.":
    "Тихо запускаться в системном трее при входе в систему, чтобы отслеживаемые сериалы проверялись автоматически.",
  "Phone control (Wi-Fi)": "Управление с телефона (Wi-Fi)",
  "Allow access from phone on local Wi-Fi": "Разрешить доступ с телефона по Wi-Fi",
  "Open this interface from your phone or tablet on the same Wi-Fi to browse catalog, queue downloads to this PC, or watch on mobile.":
    "Откройте этот интерфейс с телефона или планшета в той же Wi-Fi сети: ищите фильмы, ставьте скачивание прямо на ПК или смотрите на телефоне.",
  "Open on your phone": "Откройте на телефоне",
  Copy: "Копировать",
  "Address copied": "Адрес скопирован",
  "Could not copy address": "Не удалось скопировать адрес",
  "Other addresses:": "Другие адреса:",
  "Connect your phone to the same Wi-Fi network as this PC.":
    "Подключите телефон к тому же домашнему Wi-Fi, что и этот компьютер.",
  "Point your phone's camera at the QR code (or type the address in the browser).":
    "Наведите камеру телефона на QR-код (или введите адрес вручную в браузере).",
  "Browse and tap Download — files will save straight to your PC folder.":
    "Выбирайте фильмы и жмите «Скачать» — файлы сохранятся прямо в папку на ПК.",
  "Tip: if Windows Firewall asks for permission, allow Private networks. Only devices on your home Wi-Fi can connect.":
    "Совет: если Брандмауэр Windows запросит разрешение, разрешите доступ для частных сетей. Подключиться смогут только устройства из вашей домашней сети.",
  "No local Wi-Fi network address detected.": "Локальный Wi-Fi адрес не обнаружен.",
  "Starting local Wi-Fi access…": "Запуск доступа по Wi-Fi…",

  // Player enhancements (intro skip, subtitles, speed, PiP, next episode, shortcuts, local file)
  Intro: "Опенинг",
  "Skip intro (+85s)": "Пропустить опенинг (+85с)",
  "Skip intro": "Пропустить заставку",
  "Playback speed": "Скорость воспроизведения",
  "No subtitles": "Субтитров нет",
  Off: "Выкл",
  "Subtitle size": "Размер субтитров",
  Small: "Мелкий",
  Medium: "Обычный",
  Large: "Крупный",
  "Picture-in-Picture": "Картинка в картинке",
  "Next episode in {n}s": "Следующая серия через {n}с",
  "Watch now": "Смотреть сейчас",
  "Keyboard shortcuts": "Горячие клавиши",
  "Play / Pause": "Воспроизведение / Пауза",
  "Hold Space / Mouse": "Удержание Пробел / ЛКМ",
  "Temporary 2× speed": "Временная скорость 2×",
  "Seek ±15s": "Перемотка ±15с",
  "Jump to 0%–90%": "Переход на 0%–90%",
  "Wheel / ↑ ↓": "Колёсико / ↑ ↓",
  "Volume ±5%": "Громкость ±5%",
  "Playback speed · reset 1×": "Скорость · сброс на 1×",
  "Toggle subtitles": "Вкл/выкл субтитры",
  "Double click": "Двойной клик",
  "Show this help": "Показать эту подсказку",
  "Play from disk": "С диска",
  "Open downloaded file from disk": "Открыть скачанный файл с диска",
  "Or open downloaded file from disk": "Или открыть скачанный файл с диска",
  "Opened local file": "Открыт файл с диска",

  // QoL pack: intro duration, episode drawer, volume boost, quick search, bookmarks & watched toggle, anime preset
  "Skip intro (+{n}s)": "Пропустить опенинг (+{n}с)",
  "Right-click to change": "ПКМ — изменить длину",
  "Intro skip duration": "Длина пропуска опенинга",
  "Episodes list": "Список серий",
  "Volume boost (up to 200%)": "Усиление звука (до 200%)",
  "Volume boost: up to 200%": "Усиление звука: до 200%",
  "Volume boost: off": "Усиление звука: выкл",
  "Quick search": "Быстрый поиск",
  "Quick search films, series, anime…": "Быстрый поиск фильмов, сериалов, аниме…",
  "Sign in to kino.watch to search": "Войдите в kino.watch для поиска",
  "Type at least 2 characters — use ↑↓ and Enter to open.":
    "Введите хотя бы 2 символа — стрелки ↑↓ и Enter открывают карточку.",
  "Search failed": "Ошибка поиска",
  Bookmark: "В закладки",
  "Bookmarked ({n})": "В закладках ({n})",
  "Bookmark folders": "Папки закладок",
  "No bookmark folders yet.": "Папок закладок пока нет.",
  "Failed to load bookmarks": "Не удалось загрузить закладки",
  "Failed to update bookmark": "Не удалось обновить закладку",
  "Added to “{folder}”": "Добавлено в «{folder}»",
  "Removed from “{folder}”": "Удалено из «{folder}»",
  "Mark as watched": "Отметить просмотренной",
  "Mark as unwatched": "Снять отметку просмотра",
  "Mark season watched": "Отметить весь сезон просмотренным",
  "Mark season unwatched": "Снять отметку со всего сезона",
  "Marked as watched": "Отмечено как просмотрено",
  "Marked as unwatched": "Отметка просмотра снята",
  "Failed to update watch status": "Не удалось обновить статус просмотра",
  "Anime only": "Только аниме",
  "Quick preset: show only Anime": "Быстрый пресет: показать только аниме",
};

interface I18nValue {
  lang: Lang;
  setLang: (l: Lang) => void;
  t: (key: string, vars?: Record<string, string | number>) => string;
}

const I18nCtx = createContext<I18nValue | null>(null);

function detectLang(): Lang {
  let saved: string | null = null;
  try { saved = localStorage.getItem("kinopub.lang"); } catch { /* use browser language */ }
  if (saved === "ru" || saved === "en") return saved;
  return navigator.language?.toLowerCase().startsWith("ru") ? "ru" : "en";
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => detectLang());

  const setLang = (l: Lang) => {
    try { localStorage.setItem("kinopub.lang", l); } catch { /* language still changes for this session */ }
    document.documentElement.lang = l;
    setLangState(l);
  };

  const value = useMemo<I18nValue>(() => {
    const t = (key: string, vars?: Record<string, string | number>) => {
      let out = lang === "ru" ? RU[key] ?? key : key;
      if (vars) {
        for (const k of Object.keys(vars)) {
          out = out.split(`{${k}}`).join(String(vars[k]));
        }
      }
      return out;
    };
    return { lang, setLang, t };
  }, [lang]);

  return <I18nCtx.Provider value={value}>{children}</I18nCtx.Provider>;
}

export function useI18n(): I18nValue {
  const ctx = useContext(I18nCtx);
  if (!ctx) throw new Error("useI18n must be used within I18nProvider");
  return ctx;
}

// translate renders a dictionary key in the current language OUTSIDE React —
// for code with no hook context, like the store's SSE event handler. Components
// use useI18n().t instead, which also re-renders on a language switch.
export function translate(key: string): string {
  return detectLang() === "ru" ? RU[key] ?? key : key;
}

// looksLikeCanceled reports whether an error message is really just "the user
// stopped it". The backend already folds cancellations into a plain "canceled",
// but an older job restored from disk can still carry the raw Go chain
// ("segment 10 failed: context canceled"), so match that shape too.
export function looksLikeCanceled(msg?: string): boolean {
  if (!msg) return false;
  const m = msg.toLowerCase();
  return m === "canceled" || m === "cancelled" || m.includes("context canceled");
}

export function looksLikeDiskFull(msg?: string): boolean {
  return /no space left on device|not enough space on the disk|disk (?:is )?full|\bENOSPC\b/i.test(msg || "");
}

// looksLikeTimeout reports whether an error message indicates a network timeout
// (commonly caused by kino.watch being unreachable without a VPN).
export function looksLikeTimeout(msg?: string): boolean {
  if (!msg) return false;
  const m = msg.toLowerCase();
  return (
    m.includes("deadline exceeded") ||
    m.includes("timeout") ||
    m.includes("timed out") ||
    m.includes("context deadline") ||
    m.includes("no such host") ||
    m.includes("i/o timeout")
  );
}
