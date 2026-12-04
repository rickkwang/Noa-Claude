import { Component, type ErrorInfo, type ReactNode } from "react"

type Props = {
  children: ReactNode
  // Changing the key clears a previous failure, e.g. when a virtualized row remounts.
  resetKey?: unknown
  title?: string
  fullScreen?: boolean
  // Renders above hidden shells (e.g. SettingsDialog when data-settings-open hides .noa-app-shell).
  overlay?: boolean
  onClose?: () => void
}

type State = {
  error?: Error
  key?: unknown
}

// Isolates rendering errors so one broken turn or panel never blanks the whole app.
export class ErrorBoundary extends Component<Props, State> {
  state: State = { key: this.props.resetKey }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  static getDerivedStateFromProps(props: Props, state: State): State | null {
    return props.resetKey === state.key ? null : { key: props.resetKey, error: undefined }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(this.props.title ?? "Conversation turn failed to render", error, info.componentStack)
  }

  private retry = () => this.setState({ error: undefined })

  render() {
    if (this.state.error) {
      const title = this.props.title ?? "This turn couldn't render"
      if (this.props.fullScreen || this.props.overlay) {
        return (
          <div
            role="alert"
            style={{ visibility: "visible" }}
            className={`${this.props.overlay ? "fixed inset-0 z-50 bg-black/35 backdrop-blur-[2px]" : "h-screen w-screen bg-[var(--bg-primary,#F9F9F7)]"} flex items-center justify-center p-6 font-ui text-[var(--text-secondary,#60605E)]`}
          >
            <div className="max-w-md rounded-xl border border-[var(--border-default,#E5E5E2)] bg-[var(--bg-card,#FFFFFF)] px-5 py-4 text-[length:var(--text-chat-sm,13px)]">
              <p className="m-0 mb-1.5 font-medium text-[var(--text-primary,#2D2D2B)]">{title}</p>
              {this.state.error.message && <p className="m-0 mb-3 break-words text-caption">{this.state.error.message}</p>}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={this.retry}
                  className="noa-confirm-btn h-7 rounded-md border border-[var(--border-default,#E5E5E2)] px-3 text-caption"
                >
                  Try again
                </button>
                {this.props.onClose && (
                  <button
                    type="button"
                    onClick={() => { this.setState({ error: undefined }); this.props.onClose?.() }}
                    className="noa-confirm-btn h-7 rounded-md border border-[var(--border-default,#E5E5E2)] px-3 text-caption"
                  >
                    Close
                  </button>
                )}
              </div>
            </div>
          </div>
        )
      }
      return (
        <div role="alert" className="my-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-card)] px-4 py-3 text-[length:var(--text-chat-sm)] text-[var(--text-secondary)]">
          <p className="m-0 mb-2 font-medium text-[var(--text-primary)]">{title}</p>
          <button
            type="button"
            onClick={this.retry}
            className="noa-confirm-btn h-7 rounded-md border border-[var(--border-default)] px-3 text-caption"
          >
            Try again
          </button>
        </div>
      )
    }
    return this.props.children
  }
}
