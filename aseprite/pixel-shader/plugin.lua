-- Pixel Shader for Aseprite: animate the sprite in a window here, or in the
-- Pixel Shader app and bring the result back. Each animated layer plays right
-- above your layer, which stays as it is. See https://pixel-shader.com/guide.html.

local M = {}
local Link, Editor

function init(plugin)
  -- Another file of the extension. The built one is this file alone, with the
  -- others in it as text (PACKED, scripts/build-extension.mjs), so replacing
  -- it can't mix two versions. They keep their own paths as names: Aseprite
  -- remembers by path what the user allowed.
  function M.load(file)
    local path = app.fs.joinPath(plugin.path, file)
    if not PACKED then return dofile(path) end
    return assert(load(PACKED[file], "@" .. path))()
  end
  M.crypto = M.load("crypto.lua")
  M.wire = M.load("wire.lua")
  M.sprite = M.load("sprite.lua")
  M.config = M.load("config.lua")
  M.common = M.load("common.lua")(M)
  M.ui = M.load("ui.lua")(M.load("icons.lua"))
  M.canvas = M.load("canvas.lua")(M)
  Link = M.load("link.lua")(M)
  Editor = M.load("editor.lua")(M)

  plugin:newCommand {
    id = "PixelShaderEditor",
    title = "Pixel Shader",
    group = "edit_fx",
    onenabled = function() return app.sprite ~= nil end,
    onclick = function()
      Link.stop()
      Editor.start(plugin.preferences)
    end,
  }

  plugin:newCommand {
    id = "PixelShaderAnimate",
    title = "Pixel Shader in Browser or App",
    group = "edit_fx",
    onenabled = function() return app.sprite ~= nil end,
    onclick = function()
      -- Both write the same animation: one window at a time.
      Editor.stop()
      Link.start(plugin.preferences)
    end,
  }

  plugin:newCommand {
    id = "PixelShaderSettings",
    title = "Pixel Shader Settings",
    group = "edit_fx",
    onclick = function()
      local p = plugin.preferences
      local mode = Link.openIn(p)
      local dlg = Dialog { title = "Pixel Shader Settings" }
      dlg:radio { id = "auto", label = "Open in", text = "Automatic: the app while it's running", selected = mode == "auto" }
      dlg:newrow()
      dlg:radio { id = "app", text = "Pixel Shader app", selected = mode == "app" }
      dlg:newrow()
      dlg:radio { id = "browser", text = "Browser", selected = mode == "browser" }
      dlg:button { id = "ok", text = "Save", focus = true }
      dlg:button { id = "cancel", text = "Cancel" }
      dlg:show()
      if dlg.data.ok then p.openIn = dlg.data.app and "app" or dlg.data.browser and "browser" or "auto" end
    end,
  }
end

function exit(plugin)
  if Editor then Editor.stop(true) end
  if Link then Link.stop() end
end
