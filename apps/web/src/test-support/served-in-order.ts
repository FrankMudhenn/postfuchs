/**
 * A stand-in server that answers the AI settings with fixed objects does not
 * count its answers. The real server gives every state it hands out the next
 * place in its order (`served`, #297), so pages take a changed answer over;
 * this gives the stand-in's answers the same order. Like the server, an
 * answer takes its place when the state in it is read: here, when the
 * stand-in answers, so a request a test holds back before it is answered
 * reads a later state than one answered meanwhile. Other answers pass
 * unchanged.
 */
export function servedInOrder(fetch: typeof globalThis.fetch) {
  let last = 1
  return (async (input, init) => {
    if (!String(input).startsWith('/api/settings/ai')) return fetch(input, init)
    const response = await fetch(input, init)
    last += 1
    const seq = last
    const stamp = (settings: Record<string, unknown>) => {
      const served = settings.served as { boot: string } | undefined
      return { ...settings, served: { boot: served?.boot ?? 'b1', seq } }
    }
    const body: unknown = await response
      .clone()
      .json()
      .catch(() => undefined)
    if (typeof body !== 'object' || body === null) return response
    const record = body as Record<string, unknown>
    const stamped =
      'providers' in record
        ? stamp(record)
        : typeof record.settings === 'object' && record.settings !== null
          ? {
              ...record,
              settings: stamp(record.settings as Record<string, unknown>),
            }
          : undefined
    if (!stamped) return response
    return Response.json(stamped, {
      status: response.status,
      headers: response.headers,
    })
  }) satisfies typeof globalThis.fetch
}
