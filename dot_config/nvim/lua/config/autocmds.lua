local group = vim.api.nvim_create_augroup("user.config", { clear = true })
local autocmd = vim.api.nvim_create_autocmd

autocmd("TextYankPost", {
  group = group,
  desc = "Highlight yanked text",
  callback = function() vim.hl.on_yank() end,
})

if vim.env.HC_TERMINAL_ID then
  local copy_to_viewer = require("vim.ui.clipboard.osc52").copy("+")

  autocmd("TextYankPost", {
    group = group,
    desc = "Copy clipboard yanks to the Herdr window displaying this terminal",
    callback = function()
      local yank = vim.v.event
      if yank.operator ~= "y" then return end

      local reg = yank.regname
      if reg == "" and not vim.tbl_contains(vim.opt.clipboard:get(), "unnamedplus") then return end
      if reg ~= "" and reg ~= "+" and reg ~= "*" then return end

      local lines = yank.regcontents
      if yank.regtype == "V" then
        lines = vim.list_extend({}, lines)
        lines[#lines + 1] = ""
      end
      copy_to_viewer(lines)
    end,
  })
end

autocmd("BufReadPost", {
  group = group,
  desc = "Restore last cursor position",
  callback = function(args)
    local mark = vim.api.nvim_buf_get_mark(args.buf, '"')
    local lines = vim.api.nvim_buf_line_count(args.buf)
    if mark[1] > 0 and mark[1] <= lines then
      pcall(vim.api.nvim_win_set_cursor, 0, mark)
    end
  end,
})

autocmd("VimResized", {
  group = group,
  desc = "Equalize splits on resize",
  command = "tabdo wincmd =",
})
