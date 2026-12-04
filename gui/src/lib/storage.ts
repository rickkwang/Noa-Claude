// Safe wrappers around Web Storage so QuotaExceededError, disabled storage, or corrupted JSON never crash the UI.

export function readStorage(key: string, storage?: Storage): string | null {
  try {
    return (storage ?? localStorage).getItem(key)
  } catch {
    return null
  }
}

export function writeStorage(key: string, value: string, storage?: Storage): boolean {
  try {
    ;(storage ?? localStorage).setItem(key, value)
    return true
  } catch {
    return false
  }
}

export function removeStorage(key: string, storage?: Storage): void {
  try {
    ;(storage ?? localStorage).removeItem(key)
  } catch {
    /* Storage unavailable. */
  }
}

export function readJsonStorage<T>(key: string, fallback: T, storage?: Storage): T {
  const raw = readStorage(key, storage)
  if (raw === null) return fallback
  try {
    const parsed = JSON.parse(raw)
    return parsed === null || parsed === undefined ? fallback : (parsed as T)
  } catch {
    return fallback
  }
}
