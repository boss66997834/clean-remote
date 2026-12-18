// Injected into just the desktop bundles by the build. No package metadata in the relay.
declare const __CLEAN_REMOTE_VERSION__: string

// DSH supplies its own semver gate. The relay and offline unit tests don't need this peer.
declare module '@deepseek-ai/dsh-app-boot' {
  export function getDshRuntimeVersion(): string
  export function evaluatePluginCompatibility(manifest: object, exemptions: Record<string, string[]>, runtime: string): unknown
}
