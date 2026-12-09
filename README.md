# Lutrino

Lutrino is a macOS app for browsing installed Homebrew packages, managing updates, and tracking app and tool releases from GitHub.

## Build on macOS

### Install the build tools

1. In Terminal, run `xcode-select --install` if the Xcode Command Line Tools are missing. Finish the installation before continuing. The tools include Git and the macOS SDK needed for the desktop build. [Tauri macOS prerequisites](https://v2.tauri.app/start/prerequisites/#macos)
2. Install Node.js 22.12 or newer from the [Node.js download page](https://nodejs.org/en/download/). The installer includes npm.
3. Install the stable Rust toolchain with [rustup](https://rustup.rs/). If you already use rustup, run `rustup update stable`. Open a new Terminal window after installing and check that `node --version`, `npm --version`, and `cargo --version` work.

[Homebrew](https://brew.sh/) is optional for building. Install it to use Lutrino's Homebrew package management features.

### Clone, build, and open Lutrino

```sh
git clone https://github.com/Blacklarch/lutrino.git
cd lutrino
npm ci
APPLE_SIGNING_IDENTITY=- npm run tauri build -- --bundles app
open src-tauri/target/release/bundle/macos/Lutrino.app
```

The first build downloads and compiles Rust dependencies. The command builds the frontend automatically and produces `Lutrino.app` for the architecture of your Rust toolchain. The `-` signing identity signs the app locally for personal use without an Apple Developer account. [Tauri macOS code signing](https://v2.tauri.app/distribute/sign/macos/#ad-hoc-signing)

To keep Lutrino in Applications, run `open -R src-tauri/target/release/bundle/macos/Lutrino.app` and drag the app from Finder into Applications.

## Development

From the cloned repository, run `npm ci` if you haven't already. Then run `npm run tauri dev` to open Lutrino with live frontend reloads.

## Security

See the [security policy](.github/SECURITY.md) for reporting vulnerabilities.

## License

Lutrino is licensed under the GNU General Public License, version 3 only. See [LICENSE](LICENSE).
