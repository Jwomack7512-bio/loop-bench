# Double-click this file to start Loop Bench (no console window).
# It opens the player in its own app window and closes the helper when you close the window.
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import loop_bench  # noqa: E402

loop_bench.main()
