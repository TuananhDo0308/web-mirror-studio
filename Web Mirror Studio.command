#!/bin/bash
set -e

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

# Ensure Homebrew / NVM node is in PATH when double-clicked from macOS Finder
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | tail -n 1)/bin:$PATH"

if ! command -v node >/dev/null 2>&1; then
  echo "❌ Không tìm thấy Node.js. Vui lòng cài Node.js trước."
  read -n 1 -s -r -p "Nhấn phím bất kỳ để đóng..."
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "📦 Lần đầu chạy — đang cài dependencies..."
  npm install
fi

echo "🚀 Đang khởi động Web Mirror Studio..."
exec node src/cli.js studio --port 4100 --open
