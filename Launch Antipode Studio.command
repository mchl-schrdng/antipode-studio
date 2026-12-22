#!/bin/sh
set -eu

studio_dir=$(CDPATH='' cd -- "$(dirname "$0")" && pwd)
engine_python=${ANTIPODE_ENGINE_PYTHON:-"$studio_dir/.venv/bin/python"}

if [ ! -x "$engine_python" ]; then
  echo "Python not found. Follow the setup instructions in README.md or set ANTIPODE_ENGINE_PYTHON." >&2
  exit 1
fi

if [ "${1:-}" = "--mcp" ]; then
  exec "$engine_python" -B "$studio_dir/studio_mcp.py"
fi
exec "$engine_python" -B "$studio_dir/studio.py" --open "$@"
