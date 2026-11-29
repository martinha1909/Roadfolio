import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

export default defineConfig(({ isPreview }) => {
  const config = { base: './' };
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
