-- Fond clair/sombre qui suit macOS en direct (comme Herdr). Changer 'background'
-- recharge le thème correspondant de la paire (voir lua/themes/init.lua).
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
  -- Vertical indent guides at every level, dimmed like VSCode's: the guide uses IblIndent
  -- (linked to Whitespace, the faintest highlight each theme has) and the current treesitter
  -- scope uses IblScope (linked to Comment, a step above Whitespace but still muted).
  {
    "lukas-reineke/indent-blankline.nvim",
    main = "ibl",
    event = { "BufReadPre", "BufNewFile" },
    opts = {
      -- tab_char: for tab-indented buffers ibl draws each tab's first column and falls back to
      -- the listchars tab (spaces here), which would hide the guide.
      indent = { char = "▏", tab_char = "▏", highlight = "Whitespace" },
      scope = { enabled = true, highlight = "Comment" },
    },
  },
}
