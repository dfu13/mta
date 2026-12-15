import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const STATIC_DATA_FILES = {
  subwayStatic: 'subway-static.json',
  subwayEntrances: 'subway-entrances.json',
  pathSchedule: 'path-schedule.json',
} as const;

function writeStaticDataVersionManifest(rootDir: string) {
  const publicDir = resolve(rootDir, 'public');
  const files: Record<string, string> = {};
  const combined = createHash('sha256');

  for (const [key, filename] of Object.entries(STATIC_DATA_FILES)) {
    const filePath = resolve(publicDir, filename);
    const hash = existsSync(filePath)
      ? createHash('sha256').update(readFileSync(filePath)).digest('hex').slice(0, 12)
      : 'missing';
    files[key] = hash;
    combined.update(`${key}:${hash};`);
  }

  const manifest = {
    version: combined.digest('hex').slice(0, 12),
    files,
  };
  const nextJson = `${JSON.stringify(manifest, null, 2)}\n`;
  const targetPath = resolve(publicDir, 'data-version.json');
  const prevJson = existsSync(targetPath) ? readFileSync(targetPath, 'utf8') : '';
  if (prevJson !== nextJson) {
    writeFileSync(targetPath, nextJson, 'utf8');
  }
}

function staticDataVersionPlugin(): Plugin {
  let rootDir = process.cwd();
  return {
    name: 'static-data-version-manifest',
    configResolved(config) {
      rootDir = config.root;
    },
    buildStart() {
      writeStaticDataVersionManifest(rootDir);
    },
    configureServer() {
      writeStaticDataVersionManifest(rootDir);
    },
  };
}

export default defineConfig({
  plugins: [react(), staticDataVersionPlugin()],
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/maplibre-gl')) return 'vendor-maplibre';
          if (
            id.includes('node_modules/react') ||
            id.includes('node_modules/react-dom') ||
            id.includes('node_modules/lucide-react')
          ) {
            return 'vendor-ui';
          }
          return undefined;
        },
      },
    },
  },
});
