local function browse_first(picker)
  return function()
    require("fzf-lua")[picker]({
      fzf_opts = { ["--no-input"] = true },
      keymap = { fzf = { j = "down", k = "up", i = "show-input+unbind(i,j,k)" } },
    })
  end
end

-- smart-splits.nvim backend for the Herdr app: from Neovim's last window, the move goes on to the
-- next Herdr pane. The published Herdr backend drives the `herdr` terminal multiplexer, not the app.
local herdr_app = {
  name = "herdr-app",
  protocol_version = "3.0.0",
  detect = function()
    return vim.env.HC_TERMINAL_ID ~= nil
  end,
  move = function(direction)
    local result = vim.system({ "herdr-app", "do", "pane.go", "--direction", direction }, { text = true, timeout = 300 }):wait()
    if result.code ~= 0 then
      vim.notify("herdr-app pane.go: " .. result.stdout .. result.stderr, vim.log.levels.ERROR)
    end
    -- `pane.go` does not say whether a pane was there: with `at_edge = "stop"` both answers leave the cursor in place.
    return result.code == 0
  end,
}

return {
  {
    "smart-splits-nvim/smart-splits.nvim",
    version = "^3.0.0",
    opts = {
      move = { at_edge = "stop" },
      -- Neovim also runs outside Herdr (ssh, another terminal), where there is no pane to move to.
      mux = { backend = herdr_app, warn_if_unusable = false },
    },
    keys = {
      { "<C-h>", function() require("smart-splits").move_cursor_left() end, desc = "Window or Herdr pane left" },
      { "<C-j>", function() require("smart-splits").move_cursor_down() end, desc = "Window or Herdr pane down" },
      { "<C-k>", function() require("smart-splits").move_cursor_up() end, desc = "Window or Herdr pane up" },
      { "<C-l>", function() require("smart-splits").move_cursor_right() end, desc = "Window or Herdr pane right" },
    },
  },
  {
    "stevearc/oil.nvim",
    lazy = false,
    opts = {
      default_file_explorer = true,
      view_options = { show_hidden = true },
    },
    keys = {
      { "-", "<cmd>Oil<cr>", desc = "Open parent directory (oil)" },
    },
  },
  {
    "ibhagwan/fzf-lua",
    cmd = "FzfLua",
    opts = {},
    keys = {
      { "<leader><space>", browse_first("buffers"), desc = "Buffers" },
      { "<leader>ff", browse_first("files"), desc = "Find files" },
      { "<leader>fg", browse_first("live_grep"), desc = "Live grep" },
      { "<leader>fb", "<cmd>FzfLua buffers<cr>", desc = "Buffers" },
      { "<leader>fr", "<cmd>FzfLua oldfiles<cr>", desc = "Recent files" },
      { "<leader>fh", "<cmd>FzfLua helptags<cr>", desc = "Help tags" },
      { "<leader>fd", "<cmd>FzfLua diagnostics_workspace<cr>", desc = "Diagnostics" },
      { "<leader>fs", "<cmd>FzfLua lsp_document_symbols<cr>", desc = "Document symbols" },
      { "<leader>fk", "<cmd>FzfLua keymaps<cr>", desc = "Keymaps" },
      { "<leader>f.", "<cmd>FzfLua resume<cr>", desc = "Resume last picker" },
      { "<leader>cd", "<cmd>FzfLua lsp_definitions<cr>", desc = "Go to definition" },
      { "<leader>cr", "<cmd>FzfLua lsp_references jump1=false<cr>", desc = "Find references" },
      { "<leader>ci", "<cmd>FzfLua lsp_implementations<cr>", desc = "Go to implementation" },
      { "<leader>ct", "<cmd>FzfLua lsp_typedefs<cr>", desc = "Go to type definition" },
      { "<leader>uc", function() require("themes").pick() end, desc = "Pick colorscheme" },
    },
  },
}
