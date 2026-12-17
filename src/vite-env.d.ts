/// <reference types="svelte" />
/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Ingest endpoint URL, from .env.local (not in git). Empty: uploads off. */
  readonly VITE_INGEST_URL?: string;
  /** Ingest endpoint bearer token, from .env.local (not in git). Empty: uploads off. */
  readonly VITE_INGEST_TOKEN?: string;
}
