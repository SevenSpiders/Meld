# Meld

A fast 3D map editor for World of Warcraft 1.12.1 and 3.3.5a, for Windows, Linux and macOS. Sculpt
terrain, paint textures, place models, water and creatures, and publish the result into your own client
and server: VMaNGOS or CMaNGOS classic for 1.12.1, AzerothCore for 3.3.5a. Models and textures are read
live from your client's MPQ archives; nothing from the game is bundled. The maps of a 4.3.4 (Cataclysm)
client open too, for reading: Meld writes nothing into that client.

This is a fork of [Coldensjo/Meld](https://github.com/Coldensjo/Meld) that goes its own way.

Built with [Wails v3](https://wails.io) (Go), Svelte 5 and Three.js.

## Getting started

To build Meld you need:

- [Go](https://go.dev/dl/) 1.27.3+.
- [Bun](https://bun.sh), which runs the frontend tooling.
- The Wails v3 CLI, `wails3` (`go install github.com/wailsapp/wails/v3/cmd/wails3@v3.0.0`, the version in
  `go.mod`) for `make dev`, `make dev-page` and `make bindings`; `wails3 doctor` checks the rest. The builds need only Go.
- [golangci-lint](https://golangci-lint.run) v2 for `make check`
  (`go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@latest`); without it `make check` skips the lint.
- `make` ([GNU Make](https://www.gnu.org/software/make/); the makefile also lists the plain
  commands). On Windows the recipes run through the `sh.exe` of [Git for Windows](https://gitforwindows.org).
- Linux: `gtk3` and `webkit2gtk-4.1` from your distribution. Windows: the
  [WebView2 runtime](https://developer.microsoft.com/microsoft-edge/webview2/) (install it if missing).

To use the result you need your own WoW 1.12.1 or 3.3.5a client (or a 4.3.4 one, to look at its maps). To publish a map into a running game
you also need a server: [AzerothCore](https://github.com/azerothcore/azerothcore-wotlk) with its MySQL
database for 3.3.5a, or [VMaNGOS](https://github.com/vmangos/core) with its
[MariaDB](https://mariadb.org/download/) database for 1.12.1, and optionally the
[Benilla](https://github.com/samwhosung/benilla) client.

Run these commands from the repository root:

```bash
make dev             # run in a window with hot reload
make dev-page        # the same app as a browser page at http://localhost:34115 (the probes use it)
make build-windows   # build/bin/Meld.exe
make build-linux     # build/bin/Meld
make build-darwin    # build/bin/Meld on macOS
make test            # Go and frontend unit tests
make check           # go vet + golangci-lint + ESLint + svelte-check/tsc
```

GitHub Actions runs the checks and short tests on Linux at every push (`.github/workflows/check.yml`);
its `make build-linux` job is allowed to fail for now.

On first start, pick your WoW client folder and your server's under Edit › Preferences… › Folders.

## Publishing

File › Publish… is the one way an edit leaves Meld. It writes up to four places, each with its own tick:

| Place | What is written | Where |
| --- | --- | --- |
| Map file | The whole map as the editor has it | The `.wmap` file you saved it as |
| Game client | The changed tiles and tables | Meld's own patch: `Data/patch-4.MPQ` (3.3.5a) or `Data/patch-3.MPQ` (1.12.1); the client's archives are never touched |
| World database | The spawn edits, and a new dungeon's row | The server's world database |
| Server map data | Ground, collision and movement maps, rebuilt from the patch | The server's data folder; an AzerothCore server's own files are copied to `meld-backup` there first |

Before a publish writes anything it keeps what it replaces. **History** lists every publish with its files
and rows and can undo any of them, or put one back; **In the Game** lists everything of Meld's that the
client and the server have now, and can take all of it out. The history is kept in Meld's settings folder.

## Credits

Much of Meld's rendering of the game (particles, ribbons, clouds, WMO rooms, liquids, grass tufts and
the sun) is ported from [Benilla](https://github.com/samwhosung/benilla), the open-source 1.12.1
client by Sam; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

World of Warcraft is a trademark of Blizzard Entertainment, Inc. Meld is not affiliated with or
endorsed by Blizzard Entertainment, and it ships no Blizzard assets: every model, texture and table
it shows is read from your own client.

Meld's own code is licensed under [MIT](LICENSE-MIT) or [Apache 2.0](LICENSE-APACHE), at your option.
Code ported from other projects keeps its notices in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
