// Temporary: this attempt says nothing about the song, so try it again later.
export class Temporary extends Error {
  temporary=true
}
// Blocked: a service asked us to slow down or cannot be reached. Every song
// would fail the same way, so the whole queue waits instead of skipping them.
export class Blocked extends Error {
  blocked=true
  constructor(message,reason='limit') {super(message);this.reason=reason}
}

export const errorLine = (e,max=650) => String(e?.stderr || e?.cause?.code || e?.message || e || 'Unknown error')
  .trim().split(/\r?\n/).at(-1).slice(0,max)

const full = e => [e?.stderr,e?.message,e?.cause?.code,e?.code].filter(Boolean).join('\n')
export const isLimit = e => /not a bot|rate.?limit|too many requests|HTTP (?:Error )?429/i.test(full(e))
export const isForbidden = e => /HTTP (?:Error )?403/i.test(full(e))
export const isOffline = e => /ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|getaddrinfo|Failed to resolve/i.test(full(e))
export const isNetwork = e => !!e?.temporary || isOffline(e) || !!e?.killed || ['TimeoutError','AbortError'].includes(e?.name) ||
  /HTTP (?:Error )?5\d\d|ECONN\w+|ETIMEDOUT|UND_ERR\w*|fetch failed|timed? ?out|unable to download/i.test(full(e))
