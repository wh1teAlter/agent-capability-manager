import { defineConfig } from 'vitest/config'
import { parserAlias } from './tsdown.config.js'

export default defineConfig({ resolve: { alias: parserAlias } })
