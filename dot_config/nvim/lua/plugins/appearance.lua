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
  -- Vertical indent guides at every level (VSCode-style, drawn by indent-blankline):
  -- the guide's ink is the theme's Whitespace color at 30% strength (blend 70), a whisper
  -- of a line rather than a full-color bar; the treesitter scope of the block under the
  -- cursor stays a plain Comment, one visible step above the guides. The highlight setup
  -- hook re-computes the mix after every colorscheme change (light/dark pair included).
  {
    "lukas-reineke/indent-blankline.nvim",
    main = "ibl",
    event = { "BufReadPre", "BufNewFile" },
    opts = function()
      require("ibl.hooks").register(require("ibl.hooks").type.HIGHLIGHT_SETUP, function()
        local fg
        for _, hl_name in ipairs({ "Whitespace", "Comment" }) do
          local hl = vim.api.nvim_get_hl(0, { name = hl_name, link = false })
          if hl and hl.fg then
            fg = hl.fg
            break
          end
        end
        vim.api.nvim_set_hl(0, "IblGuide", fg ~= nil and { fg = fg, blend = 70 } or { link = "Whitespace" })
      end)
      return {
        -- tab_char: for tab-indented buffers ibl draws each tab's first column and falls back
        -- to the listchars tab (spaces here), which would hide the guide.
        indent = { char = "▏", tab_char = "▏", highlight = { "IblGuide" } },
        scope = { enabled = true, highlight = "Comment" },
      }
    end,
  },
}
