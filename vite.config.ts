import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

function readBuildVersion(): string {
  try {
    const gradlePath = resolve(__dirname, 'android/app/build.gradle');
    const gradle = readFileSync(gradlePath, 'utf8');
    const match = gradle.match(/versionName\s+["']([^"']+)["']/);
    if (match?.[1]) return match[1].trim();
  } catch {
    // Fall back to package.json when Android build config is unavailable
  }

  try {
    const pkgPath = resolve(__dirname, 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
    if (pkg.version) return pkg.version.trim();
  } catch {
    // Fall back below
  }

  return '0.0.0';
}

const APP_VERSION = readBuildVersion();

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  optimizeDeps: {
    exclude: ['libraw-wasm'],
  },
  worker: {
    format: 'es',
  },
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
  },
  preview: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
  },
});
