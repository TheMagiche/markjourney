# Backpacker work in progress, 

A Rust + WebAssembly app for building and sharing travel journeys. Each browser starts with a blank journey and keeps its own copy.

## Create and share a journey

- Edit the journey title and traveler name, then add stops and photo links.
- Changes are saved in that browser's local storage. They are not synced to other people or devices.
- **Share Link** creates a URL containing a snapshot of the journey. Anyone with that URL can view it and make their own local copy; later edits do not change the original link.
- Use **Export** and **Import** to back up or move journey data as JSON.

The app has no central database. Rust validates and updates journey data in WebAssembly in the browser.

## Host your own copy on GitHub Pages

1. Fork this repository to your GitHub account.
2. In the fork, open **Settings → Pages** and set **Source** to **GitHub Actions**.
3. Push to the `main` branch. The included workflow tests the Rust code, builds the WebAssembly app, and deploys it.
4. Open the Pages URL shown in the repository settings. That site's local storage is separate from this site and from other visitors.

## Local Development

```bash
cargo test
mkdir -p dist && cp -r web/* dist/
wasm-pack build --target web --out-dir dist/pkg
python3 -m http.server 8080 -d dist
```

Open `http://localhost:8080`.
