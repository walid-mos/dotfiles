return {
  {
    "folke/which-key.nvim",
    opts = {
      delay = 0,
      triggers = { { "<leader>", mode = "n" } },
      spec = {
        { "<leader>c", group = "Code" },
        { "<leader>f", group = "Find" },
        { "<leader>h", group = "Git hunks" },
        { "<leader>m", group = "Markdown" },
        { "<leader>u", group = "Editor settings" },
      },
    },
  },
}
