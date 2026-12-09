# Lutrino

Lutrino is a macOS app for browsing installed Homebrew packages, managing updates, and tracking app and tool releases from GitHub.

## Development

On macOS, install Node.js 22.12 or newer, Rust, and the Xcode Command Line Tools. Install Homebrew to use the package management features.

```sh
npm ci
npm run tauri dev
```

Run `npm run tauri build -- --bundles app` to build the macOS app bundle.

## Security

See the [security policy](.github/SECURITY.md) for reporting vulnerabilities.

## License

Lutrino is licensed under the GNU General Public License, version 3 only. See [LICENSE](LICENSE).
