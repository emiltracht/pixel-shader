-- Pixel Shader for Aseprite: animate the sprite in a window here, or in the
-- Pixel Shader app and bring the result back. Each animated layer plays right
-- above your layer, which stays as it is. See https://pixel-shader.com/guide.html.

local M = {}
local Link, Editor

function init(plugin)
  local function load(file) return dofile(app.fs.joinPath(plugin.path, file)) end
  M.path = plugin.path
  M.crypto = load("crypto.lua")
  M.wire = load("wire.lua")
  M.sprite = load("sprite.lua")
  M.config = load("config.lua")
  M.common = load("common.lua")(M)
  M.ui = load("ui.lua")(load("icons.lua"))
  M.canvas = load("canvas.lua")(M)
  Link = load("link.lua")(M)
  Editor = load("editor.lua")(M)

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
