export type BriefUploadContext = {
  replBridgeEnabled: boolean
  signal?: AbortSignal
}

export async function uploadBriefAttachment(
  _fullPath: string,
  _size: number,
  _ctx: BriefUploadContext,
): Promise<string | undefined> {
  return undefined
}
