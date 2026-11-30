local function browse_first(picker)
  return function()
    require("fzf-lua")[picker]({
      fzf_opts = { ["--no-input"] = true },
      keymap = { fzf = { j = "down", k = "up", i = "show-input+unbind(i,j,k)" } },
    })
  end
end

return {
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
