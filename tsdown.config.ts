import { defineConfig } from 'tsdown'
import { fileURLToPath } from 'node:url'

const bundled = ['commander', 'smol-toml', 'yaml', 'zod']

// yaml's ESM browser build omits the Node-only token and stream debug printers.
// Use it in tests and both entry points without touching the caller's environment or console.
export const parserAlias = { yaml: fileURLToPath(new URL('browser/index.js', import.meta.resolve('yaml/package.json'))) }

export default defineConfig({
  entry: ['src/cli.ts', 'src/index.ts'],
  format: 'esm',
  platform: 'node',
  target: 'node24',
  fixedExtension: false,
  dts: true,
  clean: true,
  alias: parserAlias,
  deps: { alwaysBundle: bundled, onlyBundle: bundled },
})
