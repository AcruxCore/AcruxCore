// Placeholder for local dev and plain `vite build` output. The web container
// overwrites this file at start-up from SENTRY_WEB_DSN, GA4_MEASUREMENT_ID,
// SITE_ASSISTANT_EMBED_ID and META_PIXEL_ID (see docker/40-runtime-config.sh). Empty values mean
// those features are off.
window.__ACRUXCORE_CONFIG__ = { sentryWebDsn: '', ga4MeasurementId: '', siteAssistantEmbedId: '', metaPixelId: '' };
