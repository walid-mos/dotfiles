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
  -- the guide's ink is the theme's Whitespace color at 60% strength, and the treesitter
  -- scope of the block under the cursor is Comment at half strength (blend 50).
  {
    "lukas-reineke/indent-blankline.nvim",
    main = "ibl",
    event = { "BufReadPre", "BufNewFile" },
    opts = function()
      require("ibl.hooks").register(require("ibl.hooks").type.HIGHLIGHT_SETUP, function()
        -- Guide ink = the theme's Whitespace color at 60% strength (blend 40); the scope ink
        -- = Comment at 50% (blend 50). nvim's `blend` is transparency, so LOWER = more visible;
        -- recomputed on every colorscheme load, light/dark pair included, without these groups
        -- would keep the previous theme's colors.
        for _, spec in ipairs({
          { source = "Whitespace", group = "IblGuide", blend = 40 },
          { source = "Comment", group = "IblScopeInk", blend = 50 },
        }) do
          local hl = vim.api.nvim_get_hl(0, { name = spec.source, link = false })
          if hl and hl.fg then
            vim.api.nvim_set_hl(0, spec.group, { fg = hl.fg, blend = spec.blend })
          else
            vim.api.nvim_set_hl(0, spec.group, { link = spec.source })
          end
        end
      end)
      return {
        -- tab_char: for tab-indented buffers ibl draws each tab's first column and falls back
        -- to the listchars tab (spaces here), which would hide the guide.
        indent = { char = "▏", tab_char = "▏", highlight = { "IblGuide" } },
        -- The scope's own stroke is one notch wider than the guides: "▎" (three-eighths block)
        -- against "▏" (one-eighth), so the block under the cursor reads first.
        scope = { enabled = true, highlight = { "IblScopeInk" }, char = "▎" },
      }
    end,
  },
}
