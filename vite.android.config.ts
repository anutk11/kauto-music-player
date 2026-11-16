// בנייה של ממשק הטלפון (Capacitor): אותו React ואותו עיצוב של אפליקציית המחשב, בלי רכיבי Electron
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'

export default defineConfig({
  root: path.resolve(__dirname, 'android-web'),
  base: './',
  plugins: [react()],
  css: { postcss: path.resolve(__dirname) },
  build: { outDir: path.resolve(__dirname, 'dist-android'), emptyOutDir: true, target: 'es2020' },
})
