#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
echo "请先确认所有 Inkwell 窗口显示「已保存」。"
read "confirm?停止 Inkwell 本地服务？按 y 确认，其他键取消。"
if [[ "$confirm" == "y" ]]; then
  node scripts/stop.mjs
fi
