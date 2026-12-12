declare module 'hjson' {
  export function parse(text: string, options?: Record<string, unknown>): unknown
  export function stringify(value: unknown, options?: Record<string, unknown>): string
  const hjson: {
    parse: typeof parse
    stringify: typeof stringify
  }
  export default hjson
}
