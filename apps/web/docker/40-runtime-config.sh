#!/bin/sh
# Writes /runtime-config.js from the container's environment, so the published
# web image carries no install's Sentry DSN, GA4 ID or pixel id inside its bundle. The
# official nginx image runs every executable *.sh in /docker-entrypoint.d/
# before nginx starts; src/lib/runtime-config.ts reads what this file sets.
#
# Each value is checked against the characters a real one can contain before
# it is written into JavaScript. A value that fails is dropped with a warning,
# so a stray quote in .env turns the feature off instead of breaking the page.
set -eu

out=/usr/share/nginx/html/runtime-config.js

dsn="${SENTRY_WEB_DSN:-}"
if [ -n "$dsn" ] && ! printf '%s' "$dsn" | grep -Eq '^https://[A-Za-z0-9@:/._-]+$'; then
  echo "runtime-config: SENTRY_WEB_DSN is not a https URL of plain characters; browser error reporting is off" >&2
  dsn=""
fi

ga4="${GA4_MEASUREMENT_ID:-}"
if [ -n "$ga4" ] && ! printf '%s' "$ga4" | grep -Eq '^G-[A-Z0-9]+$'; then
  echo "runtime-config: GA4_MEASUREMENT_ID is not of the form G-XXXXXXXXXX; analytics is off" >&2
  ga4=""
fi

# The public id of an agent widget to show on the marketing pages (acruxcore.com
# sets its own assistant here). Unset on a self-hosted install: no widget.
assistant="${SITE_ASSISTANT_EMBED_ID:-}"
if [ -n "$assistant" ] && ! printf '%s' "$assistant" | grep -Eq '^emb_[A-Za-z0-9]+$'; then
  echo "runtime-config: SITE_ASSISTANT_EMBED_ID is not of the form emb_XXXX; the site assistant is off" >&2
  assistant=""
fi

# The Meta Pixel id acruxcore.com measures its ads with. Unset on a self-hosted
# install: Meta's script never loads.
pixel="${META_PIXEL_ID:-}"
if [ -n "$pixel" ] && ! printf '%s' "$pixel" | grep -Eq '^[0-9]{6,20}$'; then
  echo "runtime-config: META_PIXEL_ID is not a numeric id; the Meta Pixel is off" >&2
  pixel=""
fi

printf 'window.__ACRUXCORE_CONFIG__ = {"sentryWebDsn":"%s","ga4MeasurementId":"%s","siteAssistantEmbedId":"%s","metaPixelId":"%s"};\n' "$dsn" "$ga4" "$assistant" "$pixel" > "$out"
