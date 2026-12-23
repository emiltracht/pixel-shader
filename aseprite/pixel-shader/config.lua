-- Defaults baked in when the extension is built (scripts/build-extension.mjs).
-- This copy is for running the extension straight from the repository.
return {
  appUrl = "http://localhost:5173",
  relayUrl = "http://127.0.0.1:8787",
  -- The relay inside the Pixel Shader desktop app (desktop/relay.mjs), tried first.
  desktopRelay = "http://127.0.0.1:47321",
  -- The built extension carries its package.json version, so the app can tell
  -- an older one to update; "dev" is never out of date.
  version = "dev",
}
