# Contributing to Trellis Board

Thank you for your interest in contributing to **Trellis Board**!

## Core Design Principles

Please keep all contributions aligned with these non-negotiable constraints:

1. **Strictly Read-Only**: Never add `POST`/`PUT`/`DELETE` endpoints, file mutations, or Git write commands inside the plugin or sidecar.
2. **Zero Runtime Dependencies**: Keep `packages/core`, `packages/sidecar`, and `packages/ui` free of third-party runtime npm packages and external CDN requests (pure Node.js `>= 20.0.0` ESM + vanilla HTML/CSS/JS).
3. **Path Safety & Strict CSP**: Every file URI opened in the editor must pass `toSafeFileUri` / `safeFileWithin` containment checks; UI HTML must stay compatible with `default-src 'self'`.
4. **Antigravity-Native Aesthetic**: Inherit host CSS variables from `preload.js` so light and dark themes stay harmonious and lightweight.

## Local Development

```bash
git clone https://github.com/wkin-t/trellis-board.git
cd trellis-board

# Run all unit tests (Node built-in node:test)
npm test

# Verify frontend script syntax
node --check packages/ui/public/app.js

# Launch local standalone preview server
npm run dev
# Open: http://127.0.0.1:4791/?workspace=/path/to/your/trellis/project

# Build & update local Antigravity plugin installation
npm run install:plugin
```

## Pull Request Checklist

- Add or update unit tests in `packages/core/test/` or `packages/sidecar/test/` for scanner, parser, or HTTP contract changes.
- Verify `npm test`, `node --check packages/ui/public/app.js`, and `npm run build:plugin` all succeed cleanly.
- Keep diffs focused and free of personal paths, local machine identifiers, or proprietary project fixtures.
- Follow the [Code of Conduct](./CODE_OF_CONDUCT.md).
