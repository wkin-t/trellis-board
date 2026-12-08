## Summary

<!-- Briefly describe what this PR changes and why. -->

## Verification

- [ ] `node --check packages/ui/public/app.js` passes
- [ ] `npm test` passes
- [ ] `npm run build:plugin` succeeds
- [ ] Preserves strict read-only contract (`GET` only, zero `.trellis/` or host config writes, zero external CDN/runtime deps)
- [ ] No private local paths, credentials, or proprietary project data included
