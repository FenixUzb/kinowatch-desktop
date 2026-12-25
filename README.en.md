<p align="right"><a href="README.md">Русский</a> · <b>English</b></p>

<p align="center"><img src="web/public/logo.svg" width="96" alt=""></p>
<h1 align="center">KinoWatch Desktop</h1>
<p align="center">An unofficial kino.watch client for the desktop: catalog, player and downloads in one window.</p>

<p align="center"><img src="docs/screenshots/home.jpg" width="900" alt="Home page"></p>

You need a kino.watch account with an active subscription. This is a hobby project and is not affiliated with kino.watch.

## Features

- **Home and catalog.** Shelves by section, search, filters, bookmarks, history. A series from "Continue watching" opens at the episode you stopped at.
- **Player.** Choice of voiceover, subtitles and quality, playback speed, intro skipping, volume leveling, a backup video server.
- **Downloads.** Whole films and series with the voiceovers and subtitles you pick. Each episode can be paused or retried, and the queue survives a restart.
- **Finish without internet.** The player downloads the episode ahead: into memory on a computer and a phone (up to 2 GB on a phone), and five minutes ahead into memory on a TV.
- **Seek previews.** A frame above the bar shows where you are seeking to, on the computer and on the TV.
- **What to watch?** Two questions, about time and mood, and three titles in reply.
- **From this series.** A title's page lists every part by year of release: what you have watched, what comes next and what the catalog lacks. At the end of a film the next part is offered.
- **Phone remote.** Search from the phone, play on the TV, pause, seek and switch audio. What you started on the computer goes on on the TV. Switch it on in the TV settings; it works on the home network while the TV app is open.
- **Watch together.** Pause, seeking and episode changes are repeated on a second screen on the same home network.
- **Sharper picture.** "Clarity" brings out detail, "Anime" redraws lines with the Anime4K neural network. Most visible on video up to 720p; computed on the graphics card.
- **Android apps.** Separate versions for a TV and for a phone; the phone one works in portrait and landscape. Both are on the releases page.
- **"Continue watching" on the Android TV home screen.** An episode starts with one press, if the launcher supports that row.
- **Stop after N episodes**, and watched marks in the library.
- **Memory buffer.** An episode is assembled in RAM and written to disk once. You set the limit; anything above it goes to disk.
- **Library.** Everything you downloaded on one page. Deleting removes only files the app itself downloaded.
- **Followed series.** New episodes are queued automatically, with a Windows notification when they are ready.
- **Fast server.** Once a day at startup the app measures speed and picks the best video server.
- **Phone access.** Over your home Wi-Fi, through a link with a key from Settings.
- **Incognito.** Playback is not reported to your account, and earlier history stays.

The interface is mostly in Russian; the parts inherited from the original project are also in English.

## Installation

Builds appear on the [releases page](https://github.com/FenixUzb/kinowatch-desktop/releases). They are not signed, so Windows may show a SmartScreen warning on first run: **More info → Run anyway**.

If there is no release for your system, build it yourself. You need Go 1.26 or newer and Node.js 22.12 or newer (except versions 23 and 25).

```bash
git clone https://github.com/FenixUzb/kinowatch-desktop
cd kinowatch-desktop
cd web && npm ci && npm run build && cd ..
```

Windows:

```powershell
go build -trimpath -ldflags "-s -w -H windowsgui" -o kinowatch-desktop.exe ./cmd/kinowatch-desktop
```

macOS and Linux:

```bash
make gui && ./kinowatch-desktop
```

Downloads need ffmpeg. If your system has none, use **Settings → System → Install ffmpeg**.

### Signing in

Press **Sign in**, open the link shown in a browser where you are signed in to kino.watch, and enter the code. Tokens are stored encrypted in `~/.config/kinopub/` and tied to your computer. If kino.watch does not open, turn on a VPN or set a proxy in Settings.

## Command-line flags

| Flag | Effect |
| --- | --- |
| `-addr 127.0.0.1:8769` | address and port |
| `-browser` | open in a browser instead of the app window |
| `-no-open` | start without a window, in the tray |
| `-lan` | allow access over Wi-Fi |
| `-version` | print the version |

By default the app answers only on your own computer.

## Development

The server is written in Go; the interface is React and TypeScript, embedded in the program.

```bash
make dev                 # interface with hot reload, plus the server
go test ./...            # server tests
npm test --prefix web    # interface tests
```

| Folder | Contents |
| --- | --- |
| `cmd/kinowatch-desktop` | startup, window, tray |
| `internal/gui` | API, queue, library, followed series |
| `internal/services` | kino.watch client, downloader, muxing |
| `web` | interface |

## Origin

This is a fork of [ZioSHik/kinopub-gui](https://github.com/ZioSHik/kinopub-gui), which grew out of [niazlv/kinopub-downloader](https://github.com/niazlv/kinopub-downloader). Thanks to the authors of both. Digits in the interface use Roboto (Google); icons come from [Lucide](https://lucide.dev), and the anime upscaler is [Anime4K-WebGPU](https://github.com/Anime4KWebBoost/Anime4K-WebGPU) (MIT).

## License

[PolyForm Noncommercial 1.0.0](LICENSE). You may use, change and share the program free of charge, but not sell it or use it commercially. When you share it, keep the author line from the `LICENSE` file.

Parts that came from the original projects stay under the MIT License: [LICENSE-MIT](LICENSE-MIT).
