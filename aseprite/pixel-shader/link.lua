-- One "Pixel Shader in Browser or App" session: a small window in Aseprite that
-- stays connected while you animate in the browser, and writes each export
-- into the sprite.

return function(M)
  local C, W, SP, config = M.crypto, M.wire, M.sprite, M.config
  local random, hex, ask, spriteOpen = M.common.random, M.common.hex, M.common.ask, M.common.spriteOpen
  local Link = {}
  local current

  -- An http(s) address with nothing a shell would read as syntax: the URL
  -- goes through os.execute below.
  local function plainUrl(u)
    if type(u) ~= "string" then return false end
    local host, path = u:match("^https?://([^/]*)(.*)$")
    if not host then return false end
    local name = host:match("^%[[%x:%.]+%]") or host:match("^[%w%.%-]+")
    if not name then return false end
    local port = host:sub(#name + 1)
    return (port == "" or port:match("^:%d+$") ~= nil) and (path == "" or path:match("^/[%w%./_~%-]*$") ~= nil)
  end

  local function openUrl(url)
    if M.openUrl then return M.openUrl(url) end -- tests
    if app.os.windows then
      os.execute('start "" "' .. url .. '"')
    elseif app.os.macos then
      os.execute('open "' .. url .. '"')
    else
      os.execute('xdg-open "' .. url .. '" >/dev/null 2>&1 &')
    end
  end

  local DOWNLOAD = "https://github.com/emiltracht/pixel-shader/releases/latest"

  -- Up to n bytes of a file the Pixel Shader desktop app writes for this
  -- extension (desktop/main.mjs), or nil.
  local function desktopFile(name, n)
    local home, dir = os.getenv("HOME"), nil
    if app.os.windows then
      dir = os.getenv("APPDATA")
    elseif app.os.macos then
      dir = home and home .. "/Library/Application Support"
    else
      dir = os.getenv("XDG_CONFIG_HOME")
      if not dir or dir == "" then dir = home and home .. "/.config" end
    end
    if not dir or dir == "" then return nil end
    local ok, f = pcall(io.open, app.fs.joinPath(dir, "Pixel Shader", name), "rb")
    if not ok or not f then return nil end
    local data = f:read(n)
    f:close()
    return data
  end

  -- The key the app writes while it runs (TOKEN_FILE): nil when it isn't running.
  local function desktopToken()
    local token = desktopFile("aseprite-link", 33)
    return token and #token == 32 and token or nil
  end

  -- Where the app was when it last started (LAUNCH_FILE): nil if it never ran
  -- here or isn't there any more. It goes through os.execute, so nothing a
  -- shell would read as syntax.
  local function desktopApp()
    local p = desktopFile("aseprite-app", 4096)
    if not p or p == "" or p:find('[%c"`$%%]') then return nil end
    return (app.fs.isFile(p) or app.fs.isDirectory(p)) and p or nil
  end

  local function run(cmd)
    if M.run then return M.run(cmd) end -- tests
    os.execute(cmd)
  end

  -- Starts the app; false when there's none to start.
  local function startApp()
    local p = desktopApp()
    if not p then return false end
    if app.os.windows then
      run('start "" "' .. p .. '"')
    elseif app.os.macos then
      run('open -a "' .. p .. '"')
    else
      run('"' .. p .. '" >/dev/null 2>&1 &')
    end
    return true
  end

  -- What Settings chose: "auto" (the app while it runs, else the browser),
  -- "app" or "browser".
  function Link.openIn(prefs)
    return (prefs.openIn == "app" or prefs.openIn == "browser") and prefs.openIn or "auto"
  end

  function Link.stop()
    if current then current.close() end
  end

  function Link.start(prefs)
    local sprite = app.sprite
    if not sprite then return end
    if sprite.colorMode == ColorMode.GRAY then
      return app.alert { title = "Pixel Shader", text = { "Grayscale sprites aren't supported yet.", "Switch to RGB or Indexed (Sprite > Color Mode) and try again." } }
    end
    local appUrl, relay = config.appUrl, config.relayUrl
    local function webProblem()
      if not relay or relay == "" then
        return { "This copy of the extension has no relay for the browser.", "Use the Pixel Shader app, or download the extension again." }
      end
      if not plainUrl(appUrl) or not plainUrl(relay) then
        return { "The app or relay address in config.lua isn't a plain http(s) address." }
      end
    end
    -- The app or the browser, as Settings say. Chosen, the app needn't be
    -- running (it starts once its port refuses), only to have run here once;
    -- "auto" tries it only while it runs. Anything missing is said before
    -- anything touches the sprite.
    local mode = config.desktopRelay and Link.openIn(prefs) or "browser"
    local useApp = mode == "app" or (mode == "auto" and desktopToken() ~= nil)
    if mode == "app" and not desktopToken() and not desktopApp() then
      local choice = ask("Pixel Shader", {
        "The Pixel Shader app isn't on this computer, or hasn't been opened here yet.",
        "Install it and open it once, or animate in the browser.",
      }, { "Download the app", "Use the browser", "Cancel" })
      if choice == 1 then return openUrl(DOWNLOAD) end
      if choice ~= 2 then return end
      useApp = false
    end
    if not useApp and webProblem() then return app.alert { title = "Pixel Shader", text = webProblem() } end
    -- Reopen the saved animation, or start over.
    local fresh = false
    if SP.savedProject(sprite) then
      local choice = ask("Pixel Shader", { "This sprite has an animation from Pixel Shader." },
        { "Continue editing", "Start over", "Cancel" })
      if choice == 3 or not choice then return end
      fresh = choice == 2
    end

    if not M.common.takeEdits(sprite) then return end
    Link.stop()

    -- One draw (on Windows, each one runs PowerShell): the session id, its key,
    -- and the random half of its handoffs' nonces.
    local drawn = random(52)
    local sid = hex(drawn:sub(1, 16))
    local key = drawn:sub(17, 48)
    local ch = W.channel(C, key)
    local handoffs = 0
    local function handoffNonce()
      handoffs = handoffs + 1
      return drawn:sub(49, 52) .. string.pack("<I4", handoffs)
    end
    local name = app.fs.fileTitle(sprite.filename)
    local link = sid .. "." .. W.base64url(key)
    local url -- the app's address in the browser (without the desktop app)

    local ws, dlg, timer, connect, handOver
    local closed, opened = false, false
    -- What the sprite had saved each time it was sent, and of those the ones
    -- the app exported from, with the ones it wrote: an export only replaces
    -- these. The app may refuse one it was sent, or have another on its way.
    local sent, seen = {}, {}
    -- Whether the Pixel Shader desktop app is on the other end: nil while
    -- "auto" tries it, false when the browser is used. And whether this
    -- session started it.
    local desktop, launched = useApp and (mode == "app" or nil), false
    -- Whether the browser is on the other end, and when the relay last
    -- answered: a connection can die without Aseprite noticing (after sleep,
    -- or a long idle), and then everything sent is lost.
    local up, browser, heard = false, false, os.time()
    -- What closing the app would lose, as it says: changes that aren't in the
    -- sprite yet, and layers the sprite can't take. `tells`: it's an app that
    -- says so, and closes when asked; older ones stay open.
    local edited, extra, tells = false, false, false
    -- Whether this window is on screen, whether the app was ever connected,
    -- the export to close after, and the message that asks the app to close,
    -- until it answers.
    local shown, met, exports, leaving, going = true, false, 0, nil, nil
    local session = {}
    current = session

    local function status(text)
      if M.log then M.log(text) end -- tests
      if dlg and shown and not closed then dlg:modify { id = "status", text = text } end
    end

    local function send(header, blobs)
      for _, p in ipairs(W.seal(ch, W.encode(header, blobs))) do ws:sendBinary(p) end
    end

    -- The relay answers every ping (sent each 20 s): two without an answer
    -- mean the link is gone, though the socket still looks open.
    local function stale() return up and os.time() - heard > 45 end

    local function reconnect()
      status("Reconnecting…")
      up, browser, leaving = false, false, nil
      ws:close()
      ws:connect()
    end

    local function sendSprite()
      if not spriteOpen(sprite) then return status("The sprite was closed.") end
      -- The browser asks for the art as soon as it connects.
      if stale() then return reconnect() end
      if not up then return status("Not connected to the relay yet. Try again in a moment.") end
      if not browser then
        return status(desktop and "The app isn't connected. Click Show app." or "No browser is connected. Click Open browser.")
      end
      local tree = SP.sourceTree(sprite)
      if SP.needsIds(tree) then
        -- Some layers need a lasting id first (one undo step).
        app.sprite = sprite
        app.transaction("Pixel Shader: link layers", function() SP.assignIds(tree, random) end)
      else
        SP.assignIds(tree, random)
      end
      local project = not fresh and SP.savedProject(sprite) or nil
      local head, blobs = SP.describe(sprite, tree, project)
      head.extension = config.version
      sent[#sent + 1] = SP.savedProject(sprite) or ""
      head.n = #sent
      send(head, blobs)
      status("Sent " .. #head.layers .. " layers. Animate in " .. (desktop and "Pixel Shader" or "the browser") ..
        ", then click Export to Aseprite.")
    end

    local function after(seconds, f)
      local t
      t = Timer { interval = seconds, ontick = function()
        t:stop()
        if not closed then f() end
      end }
      t:start()
    end

    -- Asks the app to close the sprite there too: its tab, and its window when
    -- nothing else is open in it. This session ends once it has ("closed").
    -- With changes we hadn't heard of it stays open ("kept").
    local function closeApp(discard)
      if not tells then return session.close() end
      local mine = { t = "close", discard = discard }
      going = mine
      if not pcall(send, mine) then return session.close() end
      after(5, function() if going == mine then session.close() end end)
    end

    local function show()
      if shown then return end
      shown = true
      dlg:show { wait = false }
    end

    local function askToSave()
      if closed then return end
      -- Nowhere to write them: the app stays open with them.
      if not spriteOpen(sprite) then return session.close() end
      -- What's discarded is what the app has now, not what's changed there later.
      pcall(send, { t = "asking" })
      local choice
      local kept = extra
      if kept then
        choice = ask("Pixel Shader", { "Layers you added in Pixel Shader can't go into the sprite.",
          "To keep them, save a project in Pixel Shader." }, { "Keep Pixel Shader Open", "Discard Changes", "Cancel" })
      else
        choice = ask("Pixel Shader", { "The sprite doesn't have your latest changes to the animation." },
          { "Save to Sprite", "Discard Changes", "Cancel" })
      end
      if closed then return end
      if choice == 2 then return closeApp(true) end
      if choice == 1 and kept then return session.close() end
      show()
      if choice ~= 1 then return end
      -- It closes once they're written (applyResult).
      exports = exports + 1
      leaving = "close" .. exports
      if not browser or not pcall(send, { t = "export", id = leaving }) then
        leaving = nil
        return status("Not saved: the app isn't connected.")
      end
      status("Saving the animation to the sprite…")
    end

    -- The person closed this window. What closing the app would lose is asked
    -- about first.
    local function leave()
      shown = false
      if closed then return end
      leaving = nil
      if not browser then
        -- The app is still starting: it's told to close once it's there.
        if met or not (opened or launched) then return session.close() end
        local mine = { t = "close" }
        going = mine
        return after(30, function() if going == mine then session.close() end end)
      end
      if not (edited or extra) then return closeApp(false) end
      -- Just after onclose: a window shown again during it stays closed.
      after(0.01, askToSave)
    end

    local function applyResult(head, blobs)
      local last = leaving and head.id == leaving
      leaving = nil
      -- The answer names its export, so a late one can't settle a newer export.
      local function applied(ok, message) send { t = "applied", id = head.id, ok = ok, message = message } end
      if not spriteOpen(sprite) then
        applied(false, "the sprite was closed in Aseprite")
        return status("The sprite was closed.")
      end
      -- Undo, or the window in here, left one the app doesn't know, maybe from a newer version.
      local saved = SP.savedProject(sprite)
      -- Older apps don't say which one they export from.
      seen[sent[head.n or #sent] or ""] = true
      if saved and not seen[saved] then
        applied(false, "the sprite's animation changed in Aseprite. To replace it, click Send art again there and export again")
        return status("The sprite's animation changed. To replace it, click Send art again and export again.")
      end
      app.sprite = sprite
      local keep = dlg.data.keep
      keep = M.common.keepPrevious(sprite, keep)
      if keep == nil then
        applied(false, "cancelled in Aseprite")
        return status("Export cancelled.")
      end
      status("Writing the animation…")
      local tree = SP.sourceTree(sprite)
      SP.assignIds(tree, random)
      local ok, layers, frames = pcall(SP.apply, sprite, tree, head, blobs, keep)
      app.refresh()
      if ok then
        fresh = false
        seen[SP.savedProject(sprite) or ""] = true
        local msg = "Added " .. layers .. " animated layer" .. (layers == 1 and "" or "s") .. " (" .. frames .. " frames) to " ..
          ((name ~= "" and name) or "the sprite")
        if SP.lastBlocked then msg = msg .. "; later frames were kept and tagged" end
        applied(true, msg)
        if M.onApplied then M.onApplied(sprite) end -- tests
        status(msg .. ". Undo with " .. (app.os.macos and "Cmd" or "Ctrl") .. "+Z.")
        if last then closeApp(false) end -- it says if there are newer changes
      else
        applied(false, tostring(layers))
        status("Couldn't write the animation: " .. tostring(layers))
      end
    end

    local function onMessage(header, blobs)
      if header.t == "hello" then
        -- Closed while the app was starting (or the link was down): it can go now.
        if going and not tells then return session.close() end
        if going then return send(going) end
        if header.needSprite then sendSprite() end
      elseif header.t == "result" then
        applyResult(header, blobs)
      elseif header.t == "edited" then
        edited, extra, tells = header.edited == true, header.layers == true, true
      elseif header.t == "closed" then
        session.close()
      elseif header.t == "kept" then
        -- Changes made since: they're asked about too.
        if going then
          going = nil
          askToSave()
        end
      elseif header.t == "unsent" and leaving and header.id == leaving then
        leaving = nil
        status("Not saved. See Pixel Shader for why.")
      end
    end

    function session.close()
      if closed then return end
      closed = true
      if current == session then current = nil end
      if timer then timer:stop() end
      if ws then ws:close() end
      if dlg then dlg:close() end
    end

    dlg = Dialog { title = "Pixel Shader", onclose = leave }
    dlg:label { id = "status", text = "Connecting…" }
    dlg:newrow()
    dlg:label { text = "Edit your own layers; each animated one plays on a layer right above it." }
    dlg:check { id = "keep", text = "Keep the previous animation (hidden)", selected = false }
    dlg:button { id = "open", text = "Open browser", onclick = function()
      if desktop then
        if up and not stale() and handOver(true) then return end
        opened = false -- shows the app once the link is back
        if stale() then reconnect() end
        if startApp() then
          launched = true
          return status("Starting Pixel Shader…")
        end
        return status("Pixel Shader isn't running. Open it and this window reconnects.")
      end
      if stale() then reconnect() end
      if url then openUrl(url) end
    end }
    dlg:button { id = "resend", text = "Send art again", onclick = function() sendSprite() end }
    dlg:button { id = "stop", text = "Close", onclick = function() dlg:close() end }
    dlg:show { wait = false }

    -- The desktop app isn't running: the relay on the web, and the app in the browser.
    local function startWeb()
      local problem = webProblem()
      if problem then
        session.close()
        return app.alert { title = "Pixel Shader", text = problem }
      end
      url = appUrl:gsub("/+$", "") .. "/#aseprite=" .. link
      connect(relay)
    end

    -- The desktop app gets the link over the relay inside it, on this
    -- computer, sealed with its token so only the app can read it; show
    -- brings its window forward. The token is read each time (the app makes
    -- a new one each launch), and every session seals with it, so the nonce
    -- is this session's random part and a count. False when the app isn't
    -- running or the socket was gone after all.
    function handOver(show)
      local appToken = desktopToken()
      if not appToken then return false end
      local packet = W.seal(W.channel(C, appToken, handoffNonce), W.encode { t = "open", link = link, show = show })[1]
      return (pcall(ws.sendText, ws, '{"t":"open","sealed":"' .. W.base64url(packet) .. '"}'))
    end

    function connect(base)
      local sock
      -- Aseprite raises here when the user doesn't allow the connection.
      local ok, err = pcall(function()
        sock = WebSocket {
          -- Aseprite's socket library has no TLS, so this is plain ws:// even
          -- when the relay is https://. Everything sent is encrypted end to end.
          url = base:gsub("^%a+://", "ws://"):gsub("/+$", "") .. "/s/" .. sid .. "?role=aseprite",
          deflate = false,
          minreconnectwait = 1,
          -- The app's relay is on this computer: retry often while it starts.
          maxreconnectwait = desktop and 2 or 15,
          onreceive = function(kind, data)
            if closed or sock ~= ws then return end
            local failed = kind == WebSocketMessageType.CLOSE or kind == WebSocketMessageType.ERROR
            if desktop == nil then
              if failed then
                desktop = false
                sock:close()
                return startWeb()
              elseif kind == WebSocketMessageType.OPEN then
                desktop = true
                dlg:modify { id = "open", text = "Show app" }
              end
            end
            if failed then
              up, browser, leaving = false, false, nil
              -- The app isn't running (or a crash left its token): start it, once.
              if desktop and not opened and not launched and startApp() then launched = true end
            else
              up, heard = true, os.time()
            end
            if kind == WebSocketMessageType.OPEN then
              if desktop then
                -- Every reconnect (the app restarted) hands the link over again, quietly.
                if handOver(not opened) then
                  status(opened and "Reconnected to the app." or "Opening Pixel Shader…")
                  opened = true
                end
              elseif not opened then
                opened = true
                status("Opening the browser…")
                openUrl(url)
              end
            elseif kind == WebSocketMessageType.TEXT then
              local ok, msg = pcall(json.decode, data)
              -- (Aseprite's json.decode gives userdata objects, not tables.)
              if ok and msg and msg.t == "peers" then
                browser = msg.web and true or false
                if browser then met = true else leaving = nil end
                -- It closed before its answer got here.
                if going and met and not browser then return session.close() end
                local who = desktop and "The app" or "Browser"
                if msg.web then status(who .. " connected (end-to-end encrypted).")
                else status(desktop and "Waiting for the app…" or "Waiting for the browser…") end
              end
            elseif kind == WebSocketMessageType.BINARY then
              local ok, whole = pcall(W.open, ch, data)
              -- Anything not sealed with this session's key is ignored.
              if ok and whole then
                local okd, header, blobs = pcall(W.decode, whole)
                if okd then
                  local okm, err = pcall(onMessage, header, blobs)
                  if not okm then status("Something went wrong: " .. tostring(err)) end
                end
              end
            elseif failed and desktop and launched and not opened then
              status("Starting Pixel Shader…")
            elseif kind == WebSocketMessageType.CLOSE then
              status("Disconnected, reconnecting…")
            elseif kind == WebSocketMessageType.ERROR then
              status(desktop and "Can't reach the Pixel Shader app. Is it still running?"
                or "Can't reach the relay. Check your connection, or use the Pixel Shader desktop app: it works offline.")
            end
          end,
        }
        ws = sock
        ws:connect()
      end)
      if not ok then
        session.close()
        app.alert { title = "Pixel Shader", text = { "Couldn't connect: " .. tostring(err),
          "If Aseprite asked about network access, allow it and run Animate again." } }
      end
    end

    timer = Timer { interval = 20, ontick = function()
      if closed or not ws then return end
      if stale() then reconnect() elseif up then pcall(ws.sendText, ws, "ping") end
    end }
    timer:start()
    if desktop then dlg:modify { id = "open", text = "Show app" } end
    -- "auto": startWeb when the app doesn't answer.
    if desktop ~= false then connect(config.desktopRelay) else startWeb() end
  end

  return Link
end
