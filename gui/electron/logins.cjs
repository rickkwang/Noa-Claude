// Website sign-ins for the Personal browser. Passwords are encrypted with the system keychain (safeStorage) and
// leave this process only to fill a sign-in form on the login's own origin; the agent and the bridge never see them.
const { execFile } = require('node:child_process')
const { createDecipheriv, pbkdf2Sync, randomUUID } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const MODES = ['auto', 'ask']
const CHROME_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome', 'Default')

const run = (file, args) => new Promise((resolve, reject) => execFile(file, args, { timeout: 60_000 }, (error, stdout) => error ? reject(error) : resolve(String(stdout).trim())))

function originOf(value) {
  const url = URL.parse(String(value ?? '').trim())
  return url && (url.protocol === 'https:' || url.protocol === 'http:') ? url.origin : undefined
}

// Chrome's macOS scheme: AES-128-CBC under a key derived from the "Chrome Safe Storage" keychain item, prefixed "v10".
function chromeDecrypt(key, value, stripDigest) {
  const bytes = Buffer.from(value ?? [])
  if (bytes.subarray(0, 3).toString() !== 'v10') return bytes.toString('utf8')
  const decipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '))
  const plain = Buffer.concat([decipher.update(bytes.subarray(3)), decipher.final()])
  // Cookie databases from version 24 on prefix each value with a SHA-256 of its domain.
  return (stripDigest ? plain.subarray(32) : plain).toString('utf8')
}

// Reads a Chrome database from a copy, so an open browser's lock or journal never blocks or changes it.
function readChromeTable(file, query) {
  const { DatabaseSync } = require('node:sqlite')
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'noa-chrome-'))
  try {
    fs.copyFileSync(file, path.join(copy, 'db'))
    const db = new DatabaseSync(path.join(copy, 'db'), { readOnly: true })
    try { return query(db) } finally { db.close() }
  } finally {
    fs.rmSync(copy, { recursive: true, force: true })
  }
}

// `file` is resolved on use, after the app has set its data folder. `chromeDir` and `chromeSecret` stand in for the real profile and keychain item in tests.
function createLogins({ file, encryption, partitionFor, chromeDir = CHROME_DIR, chromeSecret = () => run('/usr/bin/security', ['find-generic-password', '-w', '-s', 'Chrome Safe Storage']) }) {
  // A missing file is no logins; an unreadable one stops here rather than being overwritten with none.
  const read = () => {
    let text
    try { text = fs.readFileSync(file(), 'utf8') } catch (error) { if (error.code === 'ENOENT') return []; throw error }
    const logins = JSON.parse(text).logins
    if (!Array.isArray(logins)) throw new Error('The saved logins file is damaged.')
    return logins
  }
  const write = (logins) => {
    fs.mkdirSync(path.dirname(file()), { recursive: true })
    const temporary = `${file()}.${randomUUID()}.tmp`
    try {
      fs.writeFileSync(temporary, JSON.stringify({ logins }, null, 2), { mode: 0o600 })
      fs.renameSync(temporary, file())
    } finally {
      fs.rmSync(temporary, { force: true })
    }
  }
  const summary = ({ id, origin, username, mode }) => ({ id, origin, username, mode })
  const list = () => read().map(summary)

  function add(entries) {
    if (!encryption.isEncryptionAvailable()) throw new Error('The system keychain is not available, so logins cannot be stored securely.')
    const logins = read()
    for (const entry of entries) {
      const origin = originOf(entry.origin)
      if (!origin || typeof entry.password !== 'string' || !entry.password) throw new Error('Enter an HTTP or HTTPS site and a password.')
      const username = String(entry.username ?? '').trim()
      const password = encryption.encryptString(entry.password).toString('base64')
      const existing = logins.find(login => login.origin === origin && login.username === username)
      if (existing) existing.password = password
      else logins.push({ id: randomUUID(), origin, username, password, mode: MODES.includes(entry.mode) ? entry.mode : 'ask' })
    }
    write(logins)
  }

  function update(id, change) {
    const logins = read()
    const index = logins.findIndex(login => login.id === id)
    if (index < 0) throw new Error('This login no longer exists.')
    if (change === 'remove') logins.splice(index, 1)
    else if (MODES.includes(change)) logins[index].mode = change
    else throw new Error('Unknown login mode.')
    write(logins)
  }

  // The login with its password, for filling a form on its own origin only.
  function reveal(id) {
    const login = read().find(item => item.id === id)
    if (!login) throw new Error('This login no longer exists.')
    return { ...summary(login), password: encryption.decryptString(Buffer.from(login.password, 'base64')) }
  }

  // The key from the scan, kept only until the import that follows it, so the Keychain asks once.
  let scannedKey
  async function chromeKey() {
    if (process.platform === 'darwin' && chromeDir === CHROME_DIR && await run('/usr/bin/pgrep', ['-x', 'Google Chrome']).then(() => true, () => false)) {
      await run('/usr/bin/osascript', ['-e', 'quit app "Google Chrome"'])
      for (let i = 0; i < 40 && await run('/usr/bin/pgrep', ['-x', 'Google Chrome']).then(() => true, () => false); i++) await new Promise(r => setTimeout(r, 250))
    }
    let secret
    try { secret = await chromeSecret() } catch { throw new Error('Chrome’s saved data could not be unlocked. Allow Keychain access to “Chrome Safe Storage” and try again.') }
    return pbkdf2Sync(secret, 'saltysalt', 1003, 16, 'sha1')
  }

  function chromeLogins(key) {
    const loginData = path.join(chromeDir, 'Login Data')
    if (!fs.existsSync(loginData)) return []
    return readChromeTable(loginData, db => db.prepare('SELECT origin_url, username_value, password_value FROM logins WHERE blacklisted_by_user = 0').all())
      .map(row => ({ origin: originOf(row.origin_url), username: row.username_value, password: chromeDecrypt(key, row.password_value) }))
      .filter(row => row.origin && row.password)
  }

  // Sites with saved Chrome passwords, without the passwords; the import reads them again for the sites picked.
  async function chromeScan() {
    scannedKey = await chromeKey()
    const logins = chromeLogins(scannedKey)
    return { found: logins.map(({ origin, username }) => ({ origin, username })), cookies: fs.existsSync(path.join(chromeDir, 'Cookies')) }
  }

  async function chromeImport({ origins, cookies, cwd }) {
    const key = scannedKey ?? await chromeKey()
    scannedKey = undefined
    const picked = new Set(Array.isArray(origins) ? origins : [])
    const chosen = chromeLogins(key).filter(login => picked.has(login.origin))
    if (chosen.length) add(chosen)
    let copied = 0
    if (cookies && typeof cwd === 'string' && cwd) {
      const partition = partitionFor(cwd)
      const rows = readChromeTable(path.join(chromeDir, 'Cookies'), db => {
        const version = Number(db.prepare("SELECT value FROM meta WHERE key = 'version'").get()?.value ?? 0)
        return db.prepare('SELECT host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite FROM cookies').all().map(row => ({ ...row, version }))
      })
      // Only the picked sites' cookies (including their parent and sub domains) come over; they overwrite the built-in browser's.
      const sites = [...picked].flatMap(origin => URL.parse(String(origin))?.hostname ?? [])
      const sameSite = { 0: 'no_restriction', 1: 'lax', 2: 'strict' }
      for (const row of rows) {
        const host = String(row.host_key).replace(/^\./, '')
        if (!sites.some(site => site === host || site.endsWith(`.${host}`) || host.endsWith(`.${site}`))) continue
        const expires = Number(row.expires_utc) / 1e6 - 11644473600
        try {
          await partition.cookies.set({
            url: `${row.is_secure ? 'https' : 'http'}://${host}${row.path || '/'}`,
            name: row.name,
            value: row.value || chromeDecrypt(key, row.encrypted_value, row.version >= 24),
            domain: String(row.host_key).startsWith('.') ? row.host_key : undefined,
            path: row.path || '/',
            secure: !!row.is_secure,
            httpOnly: !!row.is_httponly,
            sameSite: sameSite[row.samesite] ?? 'unspecified',
            ...(expires > 0 && { expirationDate: expires }),
          })
          copied++
        } catch { /* A cookie Chromium refuses here (expired, malformed) is skipped. */ }
      }
    }
    return { logins: chosen.length, cookies: copied }
  }

  // Requests from the desktop window's Connectors settings.
  async function handle(request) {
    switch (request?.action) {
      case 'list': break
      case 'add': add([request]); break
      case 'remove': update(request.id, 'remove'); break
      case 'set-mode': update(request.id, request.mode); break
      case 'chrome-scan': return chromeScan()
      case 'chrome-import': { const imported = await chromeImport(request); return { imported, logins: list() } }
      case 'clear-cookies':
        if (typeof request.cwd !== 'string' || !request.cwd) throw new Error('Missing workspace.')
        await partitionFor(request.cwd).clearStorageData({ storages: ['cookies'] })
        break
      default: throw new Error('Unknown login request.')
    }
    return { logins: list() }
  }

  return { list, reveal, update, handle }
}

module.exports = { createLogins }
