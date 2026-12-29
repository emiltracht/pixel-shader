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
  local t = { ontick = opts.ontick, interval = opts.interval }
  function t:start() self.running = true end
  function t:stop() self.running = false end
  timers[#timers + 1] = t
  return t
end
function Dialog(opts)
  local d = { shows = 0, data = {}, buttons = {} }
  function d:label() return d end
  function d:newrow() return d end
  function d:check() return d end
  function d:button(b) d.buttons[b.id] = b; return d end
  function d:show()
    if d.closing then return end -- as in Aseprite: lost during onclose
    d.shows, d.closed = d.shows + 1, false
  end
  function d:close()
    if d.closed then return end
    d.closed = true
    d.closing = true
    if opts.onclose then opts.onclose() end
    d.closing = false
  end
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
check(d.closed and not timers[1].running, "stop closes the window and the timer")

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

-- Closing the window closes the app too, after asking about changes that aren't in the sprite.
-- Messages here go around the wire's encryption: `told` is what the app was sent.
local told
local encode = M.wire.encode
M.wire.encode = function(header, blobs)
  if header.t ~= "open" then told[#told + 1] = header end
  return encode({ t = header.t }, blobs)
end
M.wire.open = function(_, data) return data end
M.wire.decode = function(data) return data, {} end
M.sprite.sourceTree = function() return {} end
M.sprite.assignIds = function() end
M.sprite.handEdits = function() return {} end
app.refresh = function() end
local writes
M.sprite.apply = function() return writes() end
--- A session with the app connected, which says what closing it would lose.
local function linked(edited, layers, choice)
  reset(TOKEN, HOME)
  answer = choice -- to an animation already there
  told = {}
  app.sprites = { sprite }
  writes = function() return 1, 36 end
  Link.start({})
  local s, d = sockets[1], dialogs[1]
  s.on(K.OPEN)
  s.on(K.TEXT, '{"t":"peers","aseprite":true,"web":true}')
  s.on(K.BINARY, { t = "edited", edited = edited, layers = layers })
  return s, d
end
--- Runs the timers waiting for up to `seconds`.
local function pass(seconds)
  for i = 2, #timers do
    local t = timers[i]
    if t.running and t.interval <= seconds then t.ontick() end
  end
end
--- The person closes the window, and what waits for that runs.
local function leave(d)
  d:close()
  pass(0.1)
end
local function last() return told[#told] or {} end
--- What the app was sent, in order: "asking export applied".
local function heard()
  local out = {}
  for _, h in ipairs(told) do out[#out + 1] = h.t .. (h.discard and "!" or "") end
  return table.concat(out, " ")
end
local function is(want, what) check(heard() == want, what .. ": want " .. want .. ", got " .. heard()) end

s, d = linked(false)
leave(d)
is("close", "closed with nothing unsaved")
check(#asked == 0 and not s.closed, "...no question, and the link waits for the app's answer")
s.on(K.BINARY, { t = "closed" })
check(s.closed and not timers[1].running, "...then ends")
s, d = linked(false)
d.buttons.stop.onclick()
is("close", "the Close button closes the app as the window's own does")
s.on(K.TEXT, '{"t":"peers","aseprite":true,"web":false}')
check(s.closed, "the app went without an answer: the link ends")
s, d = linked(false)
leave(d)
pass(5)
check(s.closed, "no answer from the app: the link ends anyway")

s, d = linked(true)
answer = 2
leave(d)
is("asking close!", "Discard Changes")
s.on(K.BINARY, { t = "closed" })
check(#asked == 1 and s.closed, "Discard Changes: closed without them")
-- Changed in the app while the question was up, or just as the window closed: asked about again.
for _, edited in ipairs({ true, false }) do
  s, d = linked(edited)
  answer = 2
  leave(d)
  answer = 3
  s.on(K.BINARY, { t = "edited", edited = true })
  s.on(K.BINARY, { t = "kept" })
  check(#asked == (edited and 2 or 1) and not s.closed and not d.closed and d.shows == 2, "newer changes: asked about, and Cancel keeps them")
  pass(5)
  check(not s.closed, "newer changes: the wait for the app's answer is over")
  Link.stop()
end

for _, a in ipairs({ 3, false }) do -- Cancel, or the question closed
  s, d = linked(true)
  answer = a or nil
  leave(d)
  is("asking", "Cancel")
  check(#asked == 1 and not s.closed and not d.closed and d.shows == 2, "Cancel: the window is back, still linked")
  s.on(K.BINARY, { t = "result", id = "1" })
  check(last().t == "applied" and not s.closed, "an export after Cancel keeps the window open")
  Link.stop()
end

s, d = linked(true)
answer = 1
leave(d)
is("asking export", "Save to Sprite: the app is asked to export first")
check(not s.closed and not d.closed, "Save to Sprite: open until it's written")
s.on(K.BINARY, { t = "result", id = last().id })
is("asking export applied close", "Save to Sprite: written, then closed")
check(told[3].ok == true, "Save to Sprite: written")
-- Changed in the app while it was written.
answer = 3
s.on(K.BINARY, { t = "kept" })
check(#asked == 2 and not s.closed and not d.closed and d.shows == 2, "changes made while saving: asked about, still linked")
Link.stop()

s, d = linked(true)
answer = 1
leave(d)
writes = function() error("disk full") end
s.on(K.BINARY, { t = "result", id = last().id })
check(last().t == "applied" and last().ok == false and not s.closed and not d.closed, "Save to Sprite: not written, so nothing closes")
writes = function() return 1, 36 end
s.on(K.BINARY, { t = "result", id = "4" })
check(last().t == "applied" and not s.closed, "...and a later export doesn't close either")
Link.stop()
check(last().t == "applied", "another command takes over: the app's tab stays")

-- Save to Sprite, and its export never comes: a later one is only an export.
for what, lose in pairs({
  ["the link dropped"] = function(s)
    s.on(K.CLOSE)
    s.on(K.OPEN)
    s.on(K.TEXT, '{"t":"peers","aseprite":true,"web":true}')
  end,
  ["the app reloaded"] = function(s)
    s.on(K.TEXT, '{"t":"peers","aseprite":true,"web":false}')
    s.on(K.TEXT, '{"t":"peers","aseprite":true,"web":true}')
  end,
  ["the app couldn't export"] = function(s) s.on(K.BINARY, { t = "unsent", id = last().id }) end,
  ["another export was on its way"] = function() end,
}) do
  s, d = linked(true)
  answer = 1
  leave(d)
  lose(s)
  s.on(K.BINARY, { t = "result", id = "5" })
  check(last().t == "applied" and not s.closed and not d.closed, "Save to Sprite, " .. what .. ": a later export doesn't close")
  Link.stop()
end

-- An export only replaces an animation the app was sent or wrote.
local animation, described
M.sprite.savedProject = function() return animation end
M.sprite.needsIds = function() return false end
M.sprite.describe = function(_, _, project) described = project return { t = "sprite", layers = {} }, {} end
--- The app exports from the `n`th sprite it was sent (older apps don't say): whether it was written, as `project`.
local function exports(s, project, n)
  writes = function() animation = project return 1, 36 end
  s.on(K.BINARY, { t = "result", id = "7", n = n })
  return last().t == "applied" and last().ok
end
animation = "old"
s, d = linked(false, false, 1)
s.on(K.BINARY, { t = "hello", needSprite = true })
check(described == "old" and exports(s, "one", 1) and exports(s, "two", 1), "the animation it was sent, then its own: written over")
animation = "one"
check(exports(s, "three", 1), "undo to an export of its own: written over")
animation = "old"
check(exports(s, "four", 1), "undo to what it was sent: written over")
animation = "newer"
check(not exports(s, "five", 1) and animation == "newer" and log[#log]:find("Send art again", 1, true) ~= nil, "undo to one it never had: left, and it says what to do")
animation = nil
check(exports(s, "six", 1), "no animation: written")
animation = "newer"
s.on(K.BINARY, { t = "hello", needSprite = true })
check(described == "newer" and not exports(s, "seven", 1), "sent again, but this export is from before: left")
animation = "old"
s.on(K.BINARY, { t = "hello", needSprite = true })
check(exports(s, "eight", 3), "sent once more: written over")
animation = "newer"
check(not exports(s, "nine", 3), "redo to one the app never exported from: left, it may have refused it")
s.on(K.BINARY, { t = "hello", needSprite = true })
check(exports(s, "ten", 4), "sent again and exported from: written over")
animation = "from elsewhere"
s.on(K.BINARY, { t = "hello", needSprite = true })
check(exports(s, "eleven"), "an older app: what it was last sent is written over")
Link.stop()
-- Starting over replaces the one there was, also when the art is sent twice first.
animation = "newer"
s, d = linked(false, false, 2)
s.on(K.BINARY, { t = "hello", needSprite = true })
s.on(K.BINARY, { t = "hello", needSprite = true })
check(described == nil and exports(s, "mine"), "start over: the old one isn't sent, and is written over")
s.on(K.BINARY, { t = "hello", needSprite = true })
check(described == "mine", "start over: its own is sent from then on")
Link.stop()
animation = nil

-- Layers added in the app can't go into the sprite: that isn't offered.
s, d = linked(true, true)
answer = 1
leave(d)
is("asking", "layers of the app's own")
check(asked[1].buttons[1] == "Keep Pixel Shader Open" and s.closed and d.closed, "layers of the app's own: the app stays open with them")

s, d = linked(true)
app.sprites = {}
leave(d)
check(#asked == 0 and #told == 0 and s.closed, "the sprite is gone and the app has changes: the app stays open with them")

s, d = linked(true)
s.on(K.TEXT, '{"t":"peers","aseprite":true,"web":false}')
leave(d)
check(#asked == 0 and #told == 0 and s.closed, "the app is closed already: no question")

-- Closed before the app was there: it's told once it is, and gets no sprite.
local function starting()
  reset(TOKEN, HOME)
  told, app.sprites = {}, { sprite }
  Link.start({})
  sockets[1].on(K.OPEN)
  leave(dialogs[1])
  return sockets[1], dialogs[1]
end
s, d = starting()
check(not s.closed and #told == 0, "closed while the app starts: waits for it")
s.on(K.TEXT, '{"t":"peers","aseprite":true,"web":true}')
s.on(K.BINARY, { t = "edited", edited = false })
s.on(K.BINARY, { t = "hello", needSprite = true })
is("close", "closed while the app starts: it closes once it's there")
s.on(K.BINARY, { t = "closed" })
check(s.closed, "...and the link ends")
s = starting()
s.on(K.TEXT, '{"t":"peers","aseprite":true,"web":true}')
s.on(K.BINARY, { t = "hello", needSprite = true })
check(#told == 0 and s.closed, "closed while an older app starts: the link ends, as before")
s = starting()
pass(30)
check(s.closed, "the app never came: the link ends")
-- Nothing was opened yet: nothing to wait for.
reset(TOKEN, HOME)
Link.start({})
leave(dialogs[1])
check(sockets[1].closed, "closed before anything was opened: the link ends")

-- An app from before it could close: this window just closes.
reset(TOKEN, HOME)
told = {}
Link.start({})
s, d = sockets[1], dialogs[1]
s.on(K.OPEN)
s.on(K.TEXT, '{"t":"peers","aseprite":true,"web":true}')
leave(d)
check(#told == 0 and s.closed, "an older app: nothing sent, the link ends")
