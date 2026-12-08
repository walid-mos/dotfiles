-- Ink/dark mode-auto colorscheme pair plus the visuals that must follow any theme.
return {
  -- Fond clair/sombre qui suit macOS en direct (comme Herdr). Changer 'background'
  -- recharge le thème correspondant de la paire (voir lua/themes/init.lua).
  {
    "f-person/auto-dark-mode.nvim",
    lazy = false,
    opts = {
      update_interval = 3000,
      fallback = "light",
      set_dark_mode = function() vim.o.background = "dark" end,
      set_light_mode = function() vim.o.background = "light" end,
    },
  },
  {
    "lukas-reineke/indent-blankline.nvim",
    main = "ibl",
    event = { "BufReadPre", "BufNewFile" },
    opts = function()
      local hooks = require("ibl.hooks")
      hooks.register(hooks.type.HIGHLIGHT_SETUP, function()
        local bg = vim.api.nvim_get_hl(0, { name = "Normal", link = false }).bg
        -- ibl overlays guides with hl_mode = "combine", so mix the foreground into the theme background here.
        for _, spec in ipairs({
          { source = "Whitespace", group = "IblGuide", fade = 40 },
          { source = "Comment", group = "IblScopeInk", fade = 50 },
        }) do
          local fg = vim.api.nvim_get_hl(0, { name = spec.source, link = false }).fg
          if fg and bg then
            local color = 0
            for _, shift in ipairs({ 16, 8, 0 }) do
              local front = bit.band(bit.rshift(fg, shift), 255)
              local back = bit.band(bit.rshift(bg, shift), 255)
              local channel = math.floor((front * (100 - spec.fade) + back * spec.fade + 50) / 100)
              color = color + bit.lshift(channel, shift)
            end
            vim.api.nvim_set_hl(0, spec.group, { fg = color })
          else
            vim.api.nvim_set_hl(0, spec.group, { link = spec.source })
          end
        end
      end)
      return {
        -- tab_char: for tab-indented buffers ibl draws each tab's first column and falls back
        -- to the listchars tab (spaces here), which would hide the guide.
        indent = { char = "▏", tab_char = "▏", highlight = { "IblGuide" } },
        scope = { enabled = true, highlight = { "IblScopeInk" }, char = "▎" },
      }
    end,
  },
}
