# Security

Please report security problems privately, not in a public issue: use **Report a vulnerability** on
this repository's [Security tab](https://github.com/emiltracht/pixel-shader/security/advisories/new).
Say what you found and how to reproduce it. If the form isn't there, write to the address in the
[legal notice](https://www.pixel-shader.com/impressum.html).

Fixes go into the live site and the newest desktop release and Aseprite extension; older versions
don't get their own.

Most useful to hear about:

- anything that lets the relay, a website or another program read or change art sent between
  Aseprite and the app (`src/bridge/`, `aseprite/pixel-shader/`, `relay/`, `desktop/relay.mjs`)
- a project, image or Aseprite file that runs code when it's opened
- a way out of the desktop app's sandbox, or into its updates
- the usage stats storing anything beyond the counts in `stats/README.md`
