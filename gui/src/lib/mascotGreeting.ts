// How the new-task mascot greets when the page opens, picked from the hour, the weekday and when the user last worked.

export interface GreetingContext {
  now: Date
  // Newest session update in this project and across every project, in ms.
  lastHere?: number
  lastAny?: number
}

export interface Greeting {
  animation: string
}

const HOUR = 3_600_000
const DAY = 24 * HOUR

export function greetingFor({ now, lastHere, lastAny }: GreetingContext): Greeting {
  const hour = now.getHours()
  const day = now.getDay()
  const since = (at?: number) => (at === undefined ? Infinity : now.getTime() - at)
  const animation = hour < 5 ? "Coffee"
    : lastAny !== undefined && since(lastAny) >= 3 * DAY ? "Excited"
    : since(lastHere) < 2 * HOUR ? "Waving"
    : day === 5 && hour >= 17 ? "Sunglasses"
    : day === 0 || day === 6 ? "Laptop"
    : hour < 9 ? "Coffee"
    : "Waving"
  return { animation }
}
