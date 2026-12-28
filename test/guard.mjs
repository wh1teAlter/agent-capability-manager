// Preloaded only in isolated test processes. Catch even failed attempts swallowed by a scanner.
import assert from 'node:assert/strict'
import child from 'node:child_process'
import dgram from 'node:dgram'
import dns from 'node:dns'
import net from 'node:net'
import { syncBuiltinESMExports } from 'node:module'

for (const scope of ['fs.write', 'child', 'worker']) assert.equal(process.permission.has(scope), false)
const attempts = []
function deny(api, names) {
  for (const name of names) {
    api[name] = () => {
      attempts.push(name)
      throw new Error('Unexpected runtime operation')
    }
  }
}
deny(child, ['exec', 'execSync', 'execFile', 'execFileSync', 'fork', 'spawn', 'spawnSync'])
deny(net.Socket.prototype, ['connect'])
deny(net.Server.prototype, ['listen'])
deny(dgram, ['createSocket'])
deny(dns, ['lookup', 'resolve'])
deny(globalThis, ['fetch'])
syncBuiltinESMExports()
process.on('exit', () => assert.deepEqual(attempts, []))
