import type { Handle, Tls } from "./proxy-agent-types.js"

// Workers have no Node dispatcher API; proxy profiles fail closed on this runtime.
export function create(_url: string, _tls: Tls | undefined): Handle | undefined {
  return undefined
}

export * as ProxyAgentFactory from "./proxy-agent.workerd.js"
