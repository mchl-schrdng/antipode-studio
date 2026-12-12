#!/bin/zsh
set -eu

studio_dir="${0:A:h}"
default_python="$studio_dir/.venv/bin/python"
if [[ ! -x "$default_python" ]]; then
  default_python="$HOME/Documents/ChatGPT/antipode-audio-final/.venv/bin/python"
fi
engine_python="${ANTIPODE_ENGINE_PYTHON:-$default_python}"

if [[ ! -x "$engine_python" ]]; then
  print -u2 "Le moteur Antipode est introuvable. Indique le Python de son environnement via ANTIPODE_ENGINE_PYTHON."
  exit 1
fi

if [[ "${1:-}" == "--mcp" ]]; then
  exec "$engine_python" -B "$studio_dir/studio_mcp.py"
fi
exec "$engine_python" -B "$studio_dir/studio.py" --open "$@"
