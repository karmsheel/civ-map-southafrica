/**
 * Minimal ambient declarations for the Node built-ins used by the test suite.
 *
 * The app tsconfig deliberately only loads `vite/client` types (no @types/node,
 * no new dependencies allowed), so tests declare the two functions they use.
 * Runtime is real Node 22; these are type-only shims.
 */

declare module 'node:fs' {
  export function readFileSync(path: URL | string, encoding: 'utf8'): string;
  export function readFileSync(path: URL | string): Uint8Array;
}

declare module 'node:path' {
  export function resolve(...paths: string[]): string;
  export function dirname(path: string): string;
}
