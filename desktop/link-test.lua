-- For test.mjs: aseprite/pixel-shader/link.lua in a fake Aseprite (fengari).
-- test.mjs passes the extension's sources, the desktop app's token, where to
-- report, ChaCha20-Poly1305's seal, and the token of the app's next launch;
-- it gets back failed checks and the handoffs to try on the real relay:
--   report("fail", what) / report("handoff" | "rotated" | "session", text)
local SRC, TOKEN, report, seal, NEXT_TOKEN = ...

WebSocketMessageType = { OPEN = 1, TEXT = 2, BINARY = 3, CLOSE = 4, ERROR = 5 }
local K = WebSocketMessageType
ColorMode = { GRAY = 99 }
-- Enough of Aseprite's json for the open message (W.encode) and peers.
json = {
  encode = function(t)
    local out = {}
    for k, v in pairs(t) do
      local value = type(v) == "string" and '"' .. v .. '"' or type(v) == "table" and "{}" or tostring(v)
      out[#out + 1] = '"' .. k .. '":' .. value
    end
    return "{" .. table.concat(out, ",") .. "}"
  end,
  decode = function(s) return { t = s:match('"t":"(%a+)"'), web = s:find('"web":true') ~= nil } end,
}

-- One fake world per scenario.
local sockets, dialogs, timers, opened, alerts, log, files, env, runs, asked, answer
local refuseSockets, failSend = false, false
local APPIMAGE = "/home/ase/Apps/Pixel Shader.AppImage"
-- launch: where the app said it lives (its aseprite-app file), if it ever ran.
local function reset(token, vars, launch)
  sockets, dialogs, timers, opened, alerts, log, runs, asked, answer = {}, {}, {}, {}, {}, {}, {}, {}, nil
  files = { ["/dev/urandom"] = string.rep("\1", 64) }
  local dir = (app.os.macos and vars.HOME .. "/Library/Application Support" or app.os.windows and vars.APPDATA
    or vars.XDG_CONFIG_HOME or vars.HOME .. "/.config") .. "/Pixel Shader/"
  if token then files[dir .. "aseprite-link"] = token end
  if launch then
    files[dir .. "aseprite-app"] = launch
    files[launch] = "ELF"
  end
  env = vars
  refuseSockets, failSend = false, false
end

function WebSocket(t)
  if refuseSockets then error("access denied") end
  local s = { url = t.url, on = t.onreceive, sent = {} }
  function s:connect() self.connected = true end
  function s:close() self.closed = true end
  function s:sendText(x)
    if failSend then error("socket closed") end
    self.sent[#self.sent + 1] = x
  end
  function s:sendBinary() end
  sockets[#sockets + 1] = s
  return s
end
function Timer(opts)
  local t = { ontick = opts.ontick }
  function t:start() self.running = true end
  function t:stop() self.running = false end
  timers[#timers + 1] = t
  return t
end
function Dialog()
  local d = { data = {}, buttons = {} }
  function d:label() return d end
  function d:newrow() return d end
  function d:check() return d end
  function d:button(b) d.buttons[b.id] = b; return d end
  function d:show() end
  function d:close() d.closed = true end
  function d:modify(m) if m.id == "open" then d.openText = m.text end end
  dialogs[#dialogs + 1] = d
  return d
end
io = { open = function(path)
  local data = files[path]
  if not data then return nil end
  return { read = function(_, n) return n == "a" and data or data:sub(1, n) end, close = function() end }
end }
os.getenv = function(name) return env[name] end
local sprite = { colorMode = 0, filename = "/art/tree.aseprite" }
app = {
  sprite = sprite, sprites = { sprite }, os = { linux = true },
  fs = {
    fileTitle = function() return "tree" end,
    joinPath = function(...) return table.concat({ ... }, "/") end,
    isFile = function(p) return files[p] ~= nil end,
    isDirectory = function() return false end,
  },
  alert = function(t) alerts[#alerts + 1] = t end,
}

local config = { appUrl = "https://pixel-shader.com", relayUrl = "https://relay.example", desktopRelay = "http://127.0.0.1:47321", version = "dev" }
local touched = 0
local M = {
  crypto = { seal = seal },
  wire = load(SRC.wire)(),
  config = config,
  sprite = {
    savedProject = function() return nil end,
    stillEdits = function() touched = touched + 1; return {} end,
  },
  openUrl = function(u) opened[#opened + 1] = u end,
  run = function(cmd) runs[#runs + 1] = cmd end,
  ask = function(lines, buttons) asked[#asked + 1] = { lines = lines, buttons = buttons }; return answer end,
  log = function(s) log[#log + 1] = s end,
}
M.common = load(SRC.common)()(M)
local Link = load(SRC.link)()(M)

local function check(ok, what) if not ok then report("fail", what) end end
local SID = string.rep("01", 16)
local DESKTOP = "ws://127.0.0.1:47321/s/" .. SID .. "?role=aseprite"
local WEB = "ws://relay.example/s/" .. SID .. "?role=aseprite"
local HOME = { HOME = "/home/ase" }

-- No token file: the browser and the relay on the web, never the desktop app's port.
reset(nil, HOME)
Link.start({})
check(#sockets == 1 and sockets[1].url == WEB, "no token: straight to the web relay, got " .. tostring(sockets[1] and sockets[1].url))
sockets[1].on(K.OPEN)
sockets[1].on(K.CLOSE)
sockets[1].on(K.OPEN)
check(#opened == 1 and opened[1] == "https://pixel-shader.com/#aseprite=" .. SID .. "." .. M.wire.base64url(string.rep("\1", 32)),
  "no token: the browser opens once, got " .. #opened)
check(#sockets[1].sent == 0, "no token: no handoff")

-- The desktop app runs (token in $XDG_CONFIG_HOME): a sealed handoff, shown; a reconnect hands over quietly.
reset(TOKEN, { HOME = "/home/ase", XDG_CONFIG_HOME = "/xdg" })
Link.start({})
local s, d = sockets[1], dialogs[1]
check(s.url == DESKTOP, "token: the desktop app's relay first, got " .. s.url)
s.on(K.OPEN)
check(#s.sent == 1 and d.openText == "Show app" and #opened == 0, "token: one handoff on OPEN, button reads Show app, no browser")
report("handoff", s.sent[1])
s.on(K.CLOSE)
s.on(K.OPEN)
check(#s.sent == 2, "token: a reconnect hands over again")
report("handoff", s.sent[2])
-- The app quit: Show app says so, and the next OPEN shows the app.
s.on(K.CLOSE)
d.buttons.open.onclick()
check(log[#log] == "Pixel Shader isn't running. Open it and this window reconnects.",
  "Show app while the app is gone: the message, got " .. tostring(log[#log]))
check(#s.sent == 2 and #opened == 0, "Show app while the app is gone: nothing sent, no browser")
-- A socket that closes before its OPEN callback runs: sendText raises, nothing breaks, the next OPEN tries again.
failSend = true
s.on(K.OPEN)
failSend = false
s.on(K.CLOSE)
s.on(K.OPEN)
check(#s.sent == 3, "a failed handoff is sent again on the next OPEN")
report("handoff", s.sent[3])
-- Keepalive pings only while connected.
timers[1].ontick()
check(s.sent[4] == "ping", "a ping while connected")
s.on(K.CLOSE)
timers[1].ontick()
check(#s.sent == 4, "no ping while not connected")
Link.stop()
check(d.closed and not timers[1].running, "Disconnect closes the window and the timer")

-- Automatic (the default), the app not running: the browser, even when it has run here.
reset(nil, HOME, APPIMAGE)
check(Link.openIn({}) == "auto", "Automatic by default")
Link.start({})
check(#sockets == 1 and sockets[1].url == WEB and #runs == 0, "auto, not running: the web relay, nothing started")
Link.stop()
-- A token a crash left behind: Automatic's probe is refused, and it falls back to the web.
reset(TOKEN, HOME, APPIMAGE)
Link.start({})
sockets[1].on(K.ERROR)
check(sockets[1].closed and #sockets == 2 and sockets[2].url == WEB and #runs == 0, "auto, refused: falls back to the web relay")
sockets[1].on(K.CLOSE) -- late, from the closed probe
sockets[2].on(K.OPEN)
check(#opened == 1 and #sockets[2].sent == 0 and dialogs[1].openText == nil, "auto, refused: opens the browser, keeps Open browser")
Link.stop()

-- The app chosen, not running: it starts once its port refuses, and gets the link once up.
reset(nil, HOME, APPIMAGE)
Link.start({ openIn = "app" })
s, d = sockets[1], dialogs[1]
check(#sockets == 1 and s.url == DESKTOP and d.openText == "Show app" and #runs == 0, "not running: the app's relay, nothing started yet")
s.on(K.ERROR)
s.on(K.CLOSE)
s.on(K.ERROR)
check(#runs == 1 and runs[1] == '"' .. APPIMAGE .. '" >/dev/null 2>&1 &', "refused: starts the app once, got " .. tostring(runs[1]) .. " x" .. #runs)
check(log[#log] == "Starting Pixel Shader…" and #opened == 0 and #sockets == 1, "refused: says it's starting, no browser")
files[HOME.HOME .. "/.config/Pixel Shader/aseprite-link"] = TOKEN
s.on(K.OPEN)
check(#s.sent == 1 and log[#log] == "Opening Pixel Shader…", "started: the handoff")
Link.stop()
-- The app chosen, a token a crash left behind: the port refuses, and the app starts.
reset(TOKEN, HOME, APPIMAGE)
Link.start({ openIn = "app" })
sockets[1].on(K.ERROR)
check(#runs == 1 and #sockets == 1, "app, stale token: starts the app, no web fallback")
Link.stop()
-- The app quit after the handoff: only Show app starts it again.
reset(TOKEN, HOME, APPIMAGE)
Link.start({})
s, d = sockets[1], dialogs[1]
s.on(K.OPEN)
s.on(K.ERROR)
check(#runs == 0, "the app quit: not started again by itself")
d.buttons.open.onclick()
check(#runs == 1 and log[#log] == "Starting Pixel Shader…", "the app quit: Show app starts it")
Link.stop()
-- macOS opens the .app, Windows starts the .exe.
for _, c in ipairs({ { os = { macos = true }, path = "/Applications/Pixel Shader.app", want = 'open -a "/Applications/Pixel Shader.app"' },
  { os = { windows = true }, path = "C:/Users/ase/AppData/Local/Programs/Pixel Shader/Pixel Shader.exe",
    want = 'start "" "C:/Users/ase/AppData/Local/Programs/Pixel Shader/Pixel Shader.exe"' } }) do
  app.os = c.os
  reset(nil, { HOME = "/home/ase", APPDATA = "/appdata" }, c.path)
  Link.start({ openIn = "app" })
  sockets[1].on(K.ERROR)
  check(runs[1] == c.want, "start command: want " .. c.want .. ", got " .. tostring(runs[1]))
  Link.stop()
end
app.os = { linux = true }
-- A path a shell would read as syntax is no app, nor one the app was moved away from: ask instead.
for _, bad in ipairs({ '/x/"; rm -rf ~; "', "/x/$(id)", "/x/`id`", "/x/%PATH%", "/x/a\nb", "gone" }) do
  reset(nil, HOME, bad ~= "gone" and bad or APPIMAGE)
  if bad == "gone" then files[APPIMAGE] = nil end
  answer = 3
  Link.start({ openIn = "app" })
  check(#asked == 1 and #runs == 0 and #sockets == 0, "no usable app path taken for the app: " .. bad)
end

-- Settings chose the browser: no desktop probe, even with the app running.
reset(TOKEN, HOME, APPIMAGE)
Link.start({ openIn = "browser" })
check(#sockets == 1 and sockets[1].url == WEB and #runs == 0, "browser chosen: straight to the web relay")
sockets[1].on(K.OPEN)
check(#opened == 1 and #sockets[1].sent == 0, "browser chosen: opens the browser, no handoff")
Link.stop()
-- Addresses saved by older versions' Settings are ignored.
reset(nil, HOME)
Link.start({ appUrl = "https://evil.example", relayUrl = "http://evil.example" })
sockets[1].on(K.OPEN)
check(sockets[1].url == WEB and opened[1]:find("https://pixel-shader.com/#aseprite=", 1, true) == 1, "old address settings: ignored")
Link.stop()

-- Settings chose the app, and it never ran here: ask, before anything touches the sprite.
reset(nil, HOME)
touched = 0
answer = 1
Link.start({ openIn = "app" })
check(#asked == 1 and asked[1].buttons[1] == "Download the app" and #dialogs == 0 and touched == 0, "no app: asks first")
check(opened[1] == "https://github.com/emiltracht/pixel-shader/releases/latest", "no app: Download opens the releases")
reset(nil, HOME)
answer = 2
Link.start({ openIn = "app" })
check(#sockets == 1 and sockets[1].url == WEB, "no app: Use the browser goes to the web relay")
Link.stop()
reset(nil, HOME)
answer = 3
Link.start({ openIn = "app" })
check(#sockets == 0 and #dialogs == 0 and #opened == 0, "no app: Cancel does nothing")

-- Aseprite doesn't allow the socket: a clean stop with a message.
reset(TOKEN, HOME)
refuseSockets = true
Link.start({})
check(dialogs[1].closed and not timers[1].running, "socket not allowed: window and timer closed")
check(#alerts == 1 and alerts[1].text[1]:find("Couldn't connect", 1, true) ~= nil, "socket not allowed: says so")

-- No desktop app and no relay set up: the alert comes before anything touches the sprite.
reset(nil, HOME)
config.relayUrl = ""
touched = 0
Link.start({})
check(#alerts == 1 and alerts[1].text[1] == "This copy of the extension has no relay for the browser." and touched == 0 and #dialogs == 0, "no relay: alert up front")
-- ...while the desktop app needs none.
reset(TOKEN, HOME)
Link.start({})
sockets[1].on(K.OPEN)
check(#alerts == 0 and #sockets[1].sent == 1, "the desktop app works without a web relay")
config.relayUrl = "https://relay.example"

-- The app restarted (a new token): the reconnect hands over sealed with the new one.
-- It quit (no token file): nothing is sent, and Show app says it isn't running.
local TOKEN_FILE = HOME.HOME .. "/.config/Pixel Shader/aseprite-link"
reset(TOKEN, HOME)
Link.start({})
s, d = sockets[1], dialogs[1]
s.on(K.OPEN)
s.on(K.CLOSE)
files[TOKEN_FILE] = NEXT_TOKEN
s.on(K.OPEN)
check(#s.sent == 2, "restarted app: the reconnect hands over again")
report("rotated", s.sent[2])
s.on(K.CLOSE)
files[TOKEN_FILE] = nil
s.on(K.OPEN)
d.buttons.open.onclick()
check(#s.sent == 2 and log[#log]:find("isn't running", 1, true) ~= nil, "no token file: nothing sent, Show app says so, got " .. tostring(log[#log]))
Link.stop()

-- Two sessions under one token: their handoffs (each the first of its session) get different nonces.
reset(TOKEN, HOME)
Link.start({})
sockets[1].on(K.OPEN)
files["/dev/urandom"] = string.rep("\2", 64)
Link.start({})
sockets[2].on(K.OPEN)
check(#sockets[1].sent == 1 and #sockets[2].sent == 1, "two sessions: a handoff each")
report("session", sockets[1].sent[1])
report("session", sockets[2].sent[1])
Link.stop()
