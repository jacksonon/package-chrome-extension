# Chrome Extension Build Script

This workspace includes `build-extension.cjs`, a Node.js build pipeline that bundles and obfuscates Chrome extension JavaScript using **esbuild** and **javascript-obfuscator**.

## Prerequisites

- Node.js 18 or newer.
- A Chrome extension source tree under `src/` with a valid `manifest.json`.
- Install dependencies:

```bash
npm install --save-dev esbuild javascript-obfuscator
```

## Usage

Run the build script from the project root:

```bash
node build-extension.cjs
```

Outputs are written to `dist/`. The script will:

- Bundle every JavaScript entry referenced in `manifest.json`.
- Scan all HTML files for `<script src="...">` references and bundle those scripts too.
- Obfuscate the emitted bundles with `javascript-obfuscator`.
- Copy the rest of the assets (HTML, CSS, images, etc.) unchanged.

If you need to bundle additional JavaScript files that are not referenced in the manifest, add a custom field, for example:

```json
{
  "build": {
    "additional_entries": ["popup/popup.js"]
  }
}
```

The `build` field is stripped from the generated `dist/manifest.json`. Feel free to adjust `obfuscatorOptions` inside `build-extension.cjs` to match your security/performance requirements.

> ℹ️ Only bundled output files are left in `dist/`. Any source `.js/.ts/.mjs` that isn't referenced via the manifest, HTML, or the optional `build.additional_entries` array is skipped entirely to prevent shipping unobfuscated code.
