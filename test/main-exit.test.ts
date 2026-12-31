// main() refuses a bad QUAKEWATCH_FEED_URL before it opens anything: exit code 1 and one line on stderr.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const entry = fileURLToPath(new URL('../src/server.ts', import.meta.url))

test('main: a refused QUAKEWATCH_FEED_URL exits 1 with one stderr line', () => {
  const r = spawnSync(process.execPath, ['--import', 'tsx', entry], {
    cwd: root,
    env: { ...process.env, QUAKEWATCH_FEED_URL: 'ftp://x', QUAKEWATCH_DB: ':memory:', PORT: '0' },
    encoding: 'utf8',
    timeout: 20_000,
  })
  assert.equal(r.status, 1, `status ${r.status}, signal ${r.signal}, stderr: ${r.stderr}`)
  const lines = r.stderr.trimEnd().split('\n')
  assert.equal(lines.length, 1, r.stderr)
  assert.equal(lines[0], 'QUAKEWATCH_FEED_URL must be an http:// or https:// address, got "ftp://x"')
  assert.equal(r.stdout, '')
})

test('main: an address without an http:// or https:// prefix is refused at startup', () => {
  for (const url of ['http:foo', 'https:example.com', 'http:/example.com']) {
    const r = spawnSync(process.execPath, ['--import', 'tsx', entry], {
      cwd: root,
      env: { ...process.env, QUAKEWATCH_FEED_URL: url, QUAKEWATCH_DB: ':memory:', PORT: '0' },
      encoding: 'utf8',
      timeout: 5_000,
    })
    assert.equal(r.status, 1, `expected exit 1 for ${JSON.stringify(url)}; status ${r.status}, signal ${r.signal}, stderr: ${r.stderr}`)
    const lines = r.stderr.trimEnd().split('\n')
    assert.equal(lines.length, 1, `expected one stderr line for ${JSON.stringify(url)}; got: ${r.stderr}`)
    assert.match(lines[0], /^QUAKEWATCH_FEED_URL must be an http:\/\/ or https:\/\/ address, got "/)
  }
})

test('main: a feed file wins over a refused QUAKEWATCH_FEED_URL', async () => {
  const fixture = new URL('./fixtures/usgs/recorded-2026-10-22.geojson', import.meta.url).pathname
  // The server is deliberately persistent: its refresh timer keeps the event
  // loop alive, so it never exits on its own. Spawn it, wait for the
  // listening line instead of a fixed timeout, then signal it and check the
  // exit code — no ETIMEDOUT, no silence about how it stopped.
  const child = spawn(process.execPath, ['--import', 'tsx', entry], {
    cwd: root,
    env: { ...process.env, QUAKEWATCH_FEED_FILE: fixture, QUAKEWATCH_FEED_URL: 'ftp://bad', QUAKEWATCH_DB: ':memory:', PORT: '0' },
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })

  await new Promise<void>((resolve, reject) => {
    let done = false
    const hung = setTimeout(() => {
      if (!done) { child.kill('SIGKILL'); reject(new Error('server never printed the listening line')) }
    }, 10_000)
    const finish = () => { done = true; clearTimeout(hung); resolve() }
    if (/QuakeWatch listening on http:\/\/localhost:/.test(stdout)) { finish() }
    child.stdout.on('data', () => {
      if (done) return
      if (/QuakeWatch listening on http:\/\/localhost:/.test(stdout)) finish()
    })
    child.on('error', (err: Error) => { if (!done) { done = true; clearTimeout(hung); reject(err) } })
  })

  child.kill('SIGTERM')
  const [code] = await once(child, 'exit')
  assert.equal(code, 0, `expected a clean exit after SIGTERM; code ${code}, stderr: ${stderr}`)
  assert.match(stdout, /feed: 3 events stored, 0 skipped/)
  assert.match(stdout, /QuakeWatch listening on http:\/\/localhost:/)
  // Node 22 itself writes a warning when SQLite is loaded. Take out that warning, and its
  // --trace-warnings hint, so that any line from the server still fails the test.
  const sqliteWarning = /^\(node:\d+\) ExperimentalWarning: SQLite is an experimental feature and might change at any time\n(\(Use `[^`\n]+ --trace-warnings \.\.\.` to show where the warning was created\)\n)?/m
  assert.equal(stderr.replace(sqliteWarning, ''), '')
})

test('main: no control chars', () => {
  for (const url of ['http://example.com\n/feed', 'http://example.com\u001b/feed']) {
    const r = spawnSync(process.execPath, ['--import', 'tsx', entry], {
      cwd: root,
      env: { ...process.env, QUAKEWATCH_FEED_URL: url, QUAKEWATCH_DB: ':memory:', PORT: '0' },
      encoding: 'utf8',
      timeout: 5_000,
    })
    assert.equal(r.status, 1, `expected exit 1; status ${r.status}, signal ${r.signal}, stderr: ${r.stderr} (${JSON.stringify(url)})`)
    const lines = r.stderr.trimEnd().split('\n')
    assert.equal(lines.length, 1, `expected one stderr line; got: ${r.stderr} (${JSON.stringify(url)})`)
    assert.ok(!/\p{Cc}/u.test(lines[0]), `control character in the refusal line: ${JSON.stringify(lines[0])} (${JSON.stringify(url)})`)
    assert.match(lines[0], /^QUAKEWATCH_FEED_URL must be an http:\/\/ or https:\/\/ address, got "/)
  }
})
