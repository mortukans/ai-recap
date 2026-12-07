// Web-only stub (screenshot mode) for native SDKs with no web build. The app loads these lazily inside
// try/catch (e.g. src/ads/rewarded.ts), so throwing here takes the same "SDK not present" path as an
// older native build. Resolved only for platform 'web' — see metro.config.js.
throw new Error('Native module not available on web (screenshot build).');
