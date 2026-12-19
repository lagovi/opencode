// The deep path keeps Vite, which runs under Bun where "undici" is a built-in, from leaving the import external.
import { ProxyAgent, fetch } from "undici/index.js"
import type { Handle, Tls } from "./proxy-agent-types.js"

// A dispatcher from the npm package only works with that package's own fetch, not Node's or Bun's bundled fetch.
export function create(url: string, tls: Tls | undefined): Handle | undefined {
  const agent = new ProxyAgent({
    uri: url,
    ...(tls === undefined
      ? {}
      : {
          requestTls: {
            cert: tls.cert,
            key: tls.key,
            ...(tls.passphrase === undefined ? {} : { passphrase: tls.passphrase }),
          },
        }),
  })
  return {
    // SAFETY: undici's fetch implements the WHATWG fetch contract that FetchHttpClient and the AI SDK call.
    fetch: fetch as unknown as typeof globalThis.fetch,
    dispatcher: agent,
    close: () =>
      new Promise<void>((resolve) => {
        try {
          const destroy = (agent as unknown as { destroy?: (error?: Error) => Promise<void> }).destroy
          if (typeof destroy === "function") {
            void destroy.call(agent).then(resolve, resolve)
            return
          }
          void agent.close().then(resolve, resolve)
        } catch {
          resolve()
        }
      }),
  }
}

export * as ProxyAgentFactory from "./proxy-agent.js"
