-- Keymaps sans plugin. Les keymaps de plugins vivent dans leur spec (lua/plugins/).
local map = vim.keymap.set

map("n", "<Esc>", "<cmd>nohlsearch<cr>", { desc = "Clear search highlight" })

map("n", "sv", "<cmd>vsplit<cr>", { desc = "Split vertically" })
map("n", "sh", "<cmd>split<cr>", { desc = "Split horizontally" })

map("n", "<C-h>", "<C-w>h", { desc = "Window left" })
map("n", "<C-j>", "<C-w>j", { desc = "Window down" })
map("n", "<C-k>", "<C-w>k", { desc = "Window up" })
map("n", "<C-l>", "<C-w>l", { desc = "Window right" })

-- Alt+h/j/k/l moves between windows and, from the last one, on to the next Herdr pane:
-- Herdr's `nav` mod (~/.config/herdr-app/mods/nav) hands these keys to Neovim while it has focus.
local function navigate(key, direction)
  return function()
    if vim.fn.winnr(key) ~= vim.fn.winnr() then
      vim.cmd.stopinsert()
      vim.cmd.wincmd(key)
    elseif vim.env.HC_TERMINAL_ID then
      vim.system({ "herdr-app", "do", "pane.go", "--direction", direction }, { text = true }, function(result)
        if result.code ~= 0 then
          vim.schedule(function()
            vim.notify("herdr-app pane.go: " .. result.stdout .. result.stderr, vim.log.levels.ERROR)
          end)
        end
      end)
    end
  end
end

for key, direction in pairs({ h = "left", j = "down", k = "up", l = "right" }) do
  map({ "n", "i", "x", "t" }, "<M-" .. key .. ">", navigate(key, direction), { desc = "Window or Herdr pane " .. direction })
end

-- With wrap on, j/k move by screen line; with a count (5j) they still move by real line
map({ "n", "x" }, "j", "v:count == 0 ? 'gj' : 'j'", { expr = true, desc = "Down (screen line)" })
map({ "n", "x" }, "k", "v:count == 0 ? 'gk' : 'k'", { expr = true, desc = "Up (screen line)" })

map("v", "<", "<gv", { desc = "Indent left (keep selection)" })
map("v", ">", ">gv", { desc = "Indent right (keep selection)" })

map("n", "<leader>ca", vim.lsp.buf.code_action, { desc = "Code actions" })
map("n", "<leader>ch", vim.lsp.buf.hover, { desc = "Show documentation" })
map("n", "<leader>cn", vim.lsp.buf.rename, { desc = "Rename symbol" })
map("n", "<leader>ce", vim.diagnostic.open_float, { desc = "Show diagnostics" })

map("n", "<leader>ub", function()
  vim.o.background = vim.o.background == "dark" and "light" or "dark"
end, { desc = "Toggle light/dark background" })

map("n", "<leader>uw", function()
  vim.wo.wrap = not vim.wo.wrap
end, { desc = "Toggle line wrap" })
