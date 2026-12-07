#!/bin/bash
# Runs a command under a virtual display, for Electron tests in containers.
# The screen must be larger than the app's grown window, or the overflow-growth
# tests see the OS window refuse to widen.
set -euo pipefail
export ELECTRON_DISABLE_SANDBOX=1
exec xvfb-run -a -s "-screen 0 3840x2160x24" "$@"
