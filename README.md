# Backpacker

Rust + WebAssembly starter app for backpackers to track stops across countries, cities, and towns and share journeys via URL links or JSON—hosted on GitHub Pages.

## Local Development

```bash
cargo test
mkdir -p dist && cp -r web/* dist/
wasm-pack build --target web --out-dir dist/pkg
python3 -m http.server 8080 -d dist
```

Open `http://localhost:8080`.

## GitHub Pages Deployment

1. Push this repository to GitHub (`main` branch).
2. In **Settings → Pages**, set **Source** to **GitHub Actions**.
3. The workflow in `.github/workflows/pages.yml` runs `cargo test`, builds the WASM bundle with `wasm-pack`, and publishes `dist/`.
