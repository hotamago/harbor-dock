"""Headless test client: an X11 window without a desktop file or icon, like a
game started from Steam. Usage: x11-window.py CLASS [NEW_CLASS DELAY_S]

With NEW_CLASS, the window changes its WM_CLASS after DELAY_S seconds. GNOME
then drops the window's app and creates a new one under the same id
("window:N"), which the dock must pick up. Needs python3-xlib."""
import sys
import time

from Xlib import X, display

d = display.Display()
screen = d.screen()
win = screen.root.create_window(200, 150, 400, 300, 0, screen.root_depth, X.InputOutput,
                                 X.CopyFromParent, background_pixel=screen.white_pixel)
win.set_wm_class(sys.argv[1], sys.argv[1])
win.set_wm_name('Harbor Dock X11 test window')
win.map()
d.flush()
if len(sys.argv) > 3:
    time.sleep(float(sys.argv[3]))
    win.set_wm_class(sys.argv[2], sys.argv[2])
    d.flush()
time.sleep(600)
