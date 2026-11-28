import { useEffect, useState } from "react"
import { avatarRequest, type AvatarState } from "../../api"
import { Row, Section, actionButton, dangerButton } from "./controls"

export function AvatarSection() {
  const [avatar, setAvatar] = useState<AvatarState>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")

  const run = async (method?: "POST" | "DELETE") => {
    setPending(true)
    setError("")
    try {
      setAvatar(await avatarRequest(method))
    } catch (caught) {
      setError((caught as Error).message)
    } finally {
      setPending(false)
    }
  }
  useEffect(() => { void run() }, [])

  const imported = avatar?.version != null
  return (
    <Section title="Avatar">
      <Row
        label="Muse avatar"
        icon={imported && <img src={`/api/avatar/still.webp?v=${avatar.version}`} alt="" className="size-10 shrink-0 rounded-full border border-[var(--border-default)] bg-white object-cover" />}
        description={error ? <span role="alert" className="text-[var(--text-danger)]">{error}</span>
          : imported ? `Shown over the conversation, with ${avatar.clips} of 3 animations. Import again after changing it in Muse.`
            : avatar && !avatar.museAvailable ? "Create an avatar in the Muse desktop app, then import it here."
              : "Use the animated avatar you created in the Muse desktop app."}
      >
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" className={actionButton} disabled={pending || !avatar?.museAvailable} onClick={() => void run("POST")}>
            {imported ? "Import again" : "Import from Muse"}
          </button>
          {imported && <button type="button" className={dangerButton} disabled={pending} onClick={() => void run("DELETE")}>Remove</button>}
        </div>
      </Row>
    </Section>
  )
}
