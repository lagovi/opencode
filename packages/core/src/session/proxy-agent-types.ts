/** A runtime-created outbound proxy transport. */
export interface Handle {
  readonly fetch: typeof globalThis.fetch
  readonly dispatcher: unknown
  readonly close: () => Promise<void>
}

/** Client certificate settings passed to the proxy tunnel's target TLS handshake. */
export interface Tls {
  readonly cert: string
  readonly key: string
  readonly passphrase?: string
}
