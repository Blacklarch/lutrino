# Lutrino

Lutrino lets you manage the apps and command-line tools you get from Homebrew and GitHub Releases in one library.

## Current support

- **macOS.** The universal build runs on Apple silicon and Intel Macs.
- **Homebrew.** Browse installed casks and formulae, check for updates, upgrade or uninstall packages, and hold packages at their current versions. These features use your existing Homebrew installation.
- **GitHub Releases.** Paste a repository URL to install a compatible macOS app or command-line tool and track future releases. Lutrino can also suggest some apps already installed on your Mac for tracking.
- **GitHub downloads.** Supports compatible disk images, ZIP and tar archives, and standalone command-line binaries. Lutrino opens `.pkg` files in macOS Installer and can verify published checksums when available.

## Install on macOS

1. Download the universal `.dmg` from the [latest GitHub release](https://github.com/Blacklarch/lutrino/releases/latest).
2. Open the DMG and drag **Lutrino** into **Applications**.
3. Open Lutrino from Applications. If Gatekeeper asks for approval, see [Apple’s guidance for opening downloaded apps](https://support.apple.com/en-us/102445).

Lutrino checks for signed app updates by default. Use **Settings → Updates → Automatically update Lutrino** to change that preference. An installed update takes effect the next time you open Lutrino.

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

## Publishing a macOS update

Official builds check for newer stable releases at launch and every four hours while running. They verify the update signature and install it automatically. The new version starts the next time the user quits and reopens Lutrino. Users can turn this off in Settings → Updates → Automatically update Lutrino.

1. Bump the Lutrino version in `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`, and refresh both lockfiles. Use the same version for the GitHub release tag, prefixed with `v`.
2. Prepare Developer ID signing and notarization for the public DMG. The updater signing key is separate from the Apple certificate. Use the private updater key that matches the public key in `src-tauri/tauri.release.conf.json`. [Tauri macOS signing and notarization](https://v2.tauri.app/distribute/sign/macos/)
3. Build a universal DMG and generate its update manifest from the repository root. Adjust the key path if your copy is stored elsewhere.

   ```sh
   rustup target add aarch64-apple-darwin x86_64-apple-darwin
   npm ci
   export TAURI_SIGNING_PRIVATE_KEY="$HOME/.tauri/blacklarch-lutrino-updater.key"
   npm run tauri build -- --target universal-apple-darwin --bundles app,dmg --config src-tauri/tauri.release.conf.json
   bundle=src-tauri/target/universal-apple-darwin/release/bundle
   node scripts/macos-update-manifest.mjs "$bundle/macos" > "$bundle/macos/latest.json"
   ```

4. Attach the DMG from `$bundle/dmg` and `Lutrino.app.tar.gz`, `Lutrino.app.tar.gz.sig`, and `latest.json` from `$bundle/macos` to a GitHub release with that tag. Publish it as the latest stable release after all four assets are attached. Users install the DMG the first time, and existing official builds download the signed app archive. [Tauri updater configuration](https://v2.tauri.app/plugin/updater/)

## Security

See the [security policy](.github/SECURITY.md) for reporting vulnerabilities.

## License

Lutrino is licensed under the GNU General Public License, version 3 only. See [LICENSE](LICENSE).
