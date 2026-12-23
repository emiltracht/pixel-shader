-- Pixel Shader for Aseprite: animate the sprite in the Pixel Shader web app
-- and bring the result back: each animated layer plays right above your
-- layer, which stays as it is. See https://pixel-shader.com/guide.html.

local M = {}
local Link

function init(plugin)
  local function load(file) return dofile(app.fs.joinPath(plugin.path, file)) end
  M.crypto = load("crypto.lua")
  M.wire = load("wire.lua")
  M.sprite = load("sprite.lua")
  M.config = load("config.lua")
  Link = load("link.lua")(M)

  plugin:newCommand {
    id = "PixelShaderAnimate",
    title = "Animate with Pixel Shader…",
    group = "edit_fx",
    onenabled = function() return app.sprite ~= nil end,
    onclick = function() Link.start(plugin.preferences) end,
  }

  plugin:newCommand {
    id = "PixelShaderSettings",
    title = "Pixel Shader Settings…",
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
  if Link then Link.stop() end
end
