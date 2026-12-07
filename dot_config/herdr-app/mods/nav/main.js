// Seamless pane navigation with Neovim, as vim-tmux-navigator does it for tmux.
// keys.json binds alt-h/j/k/l to nav.left/down/up/right. When the focused pane runs Neovim
// on this computer, Neovim gets the key: it moves between its own windows and, at its edge,
// asks Herdr for the next pane (lua/config/keymaps.lua of the Neovim config). In any other
// pane, Herdr moves.
//
// A key reaches this mod only while a copy of it is shown, and a shipped layout has no block
// to give it: `mod.open {name: "nav"}` starts it as an empty window, which Herdr reopens with
// the layout it was started in. A window takes every press on it and an overlay size up to 1
// is a share of the app window, so its size stays in pixels, above 1.

import { div } from "gpui-kit";
import { nextCommand, focused, panes, spaces, run, props, openOverlay, closeOverlay } from "herdr";

const KEYS = { left: "alt-h", down: "alt-j", up: "alt-k", right: "alt-l" };

function navigate(direction) {
  const at = focused();
  const pane = panes().find((p) => p.pane === at?.pane);
  // Neovim on another machine cannot ask this window for the next pane.
  const local = spaces().find((s) => s.id === at?.space)?.machine == null;
  if (local && pane?.program?.key === "nvim") run("terminal.send_key", { keys: KEYS[direction] });
  else run("pane.go", { direction });
}

export default class Nav {
  init(_props, cx) {
    const { overlay, relay } = props() ?? {};
    if (overlay && !relay) {
      openOverlay({ mod: "nav", kind: "window", key: "nav", keep: true, frame: "none", width: 2, height: 2, at: { x: 0, y: 0 }, props: { relay: true } });
      closeOverlay(overlay);
      return;
    }
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        try {
          if (!(command in KEYS)) throw new Error("unknown command");
          navigate(command);
        } catch (error) {
          console.log(`nav: ${command} failed: ${error}`);
        }
      }
    });
  }

  render() {
    return div();
  }
}
