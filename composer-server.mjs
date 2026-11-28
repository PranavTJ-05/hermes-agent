import { createServer } from 'vite'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(resolve('../../../probe.cjs'))
await require('electron').install
const electron = require('electron')
const server = await createServer({ server: { host: '127.0.0.1', port: 5179, strictPort: true } })
await server.listen()
try {
  const child = spawn(electron, [resolve('../../../probe.cjs')], {
    stdio: 'inherit',
    env: { ...process.env, HERMES_COMPOSER_PROBE_URL: 'http://127.0.0.1:5179/composer.html' }
  })
  const [code] = await once(child, 'exit')
  process.exitCode = code ?? 1
} finally {
  await server.close()
}
