export async function resolveAndPrepend<T>(
  _msg: unknown,
  content: T,
): Promise<T> {
  return content
}
