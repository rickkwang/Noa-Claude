// Persisted desktop shell preferences stored in Electron's userData directory.
const fs = require('fs')
const path = require('path')

const DEFAULTS = {
  keepInTray: true,
  keepAwakeWhileWorking: true,
  keepAwakeOnBattery: true,
}

function sanitize(raw, fallback) {
  const base = fallback ?? DEFAULTS
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    keepInTray: typeof source.keepInTray === 'boolean' ? source.keepInTray : base.keepInTray,
    keepAwakeWhileWorking:
      typeof source.keepAwakeWhileWorking === 'boolean'
        ? source.keepAwakeWhileWorking
        : base.keepAwakeWhileWorking,
    keepAwakeOnBattery:
      typeof source.keepAwakeOnBattery === 'boolean'
        ? source.keepAwakeOnBattery
        : base.keepAwakeOnBattery,
  }
}

function createDesktopPrefs(filePath, defaults = DEFAULTS) {
  const initialDefaults = sanitize(defaults, DEFAULTS)
  let prefs = { ...initialDefaults }
  try {
    const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    prefs = sanitize(saved, initialDefaults)
  } catch (error) {
    if (error && error.code !== 'ENOENT') console.warn('Could not read desktop preferences:', error.message)
  }

  function persist() {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      const temp = `${filePath}.${process.pid}.tmp`
      fs.writeFileSync(temp, `${JSON.stringify(prefs, null, 2)}\n`, 'utf8')
      fs.renameSync(temp, filePath)
    } catch (error) {
      console.warn('Could not save desktop preferences:', error.message)
    }
  }

  return {
    get() {
      return { ...prefs }
    },
    set(patch) {
      const next = sanitize({ ...prefs, ...(patch && typeof patch === 'object' ? patch : {}) }, initialDefaults)
      const changed = Object.keys(next).some((key) => next[key] !== prefs[key])
      prefs = next
      if (changed) persist()
      return { ...prefs }
    },
  }
}

module.exports = { createDesktopPrefs, DEFAULTS }
