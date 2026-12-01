import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { roadApi } from './server/road-api.mjs';

export default defineConfig(({ isPreview }) => {
  const config = {
    base: './',
    plugins: [roadApi()],
    server: {
      fs: {
        deny: ['.env', '.env.*', '*.{crt,pem,key,p12,pfx}', '**/.git/**', '**/private/**',
          '**/exploration-data/**', '**/*.sqlite*',
          ...(process.env.ROADFOLIO_ATLAS_DB ? [resolve(process.env.ROADFOLIO_ATLAS_DB) + '*'] : [])],
      },
    },
  };
  if (!isPreview) return config;

  const { ROADFOLIO_TLS_CERT, ROADFOLIO_TLS_KEY } = process.env;
  if (Boolean(ROADFOLIO_TLS_CERT) !== Boolean(ROADFOLIO_TLS_KEY)) {
    throw new Error('Set ROADFOLIO_TLS_CERT and ROADFOLIO_TLS_KEY together.');
  }

  if (ROADFOLIO_TLS_CERT && ROADFOLIO_TLS_KEY) {
    config.preview = {
      https: {
        cert: readFileSync(ROADFOLIO_TLS_CERT),
        key: readFileSync(ROADFOLIO_TLS_KEY),
      },
    };
  }
  return config;
});
