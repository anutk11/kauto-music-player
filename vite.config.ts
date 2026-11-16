import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron'
import renderer from 'vite-plugin-electron-renderer'

export default defineConfig({
  plugins: [
    react(),
    electron([
      {
        entry: 'electron/main.ts',
        vite: {
          build: {
            rollupOptions: {
              external: ['better-sqlite3', 'music-metadata', 'ffmpeg-static', 'onnxruntime-node']
            }
          }
        }
      },
      {
        // תהליך הסריקה (utilityProcess) - נבנה לקובץ נפרד dist-electron/scan-worker.js
        entry: 'electron/rec/scan-worker.ts',
        vite: {
          build: {
            rollupOptions: {
              external: ['ffmpeg-static', 'onnxruntime-node'],
              output: { entryFileNames: 'scan-worker.js' },
            },
          },
        },
      },
      {
        entry: 'electron/preload.ts',
        onstart(options) {
          options.reload()
        },
      },
    ]),
    renderer(),
  ],
})