#!/bin/bash
#
# Раннер GitHub → голый мак, каким он бывает у человека: без Homebrew, Node и
# инструментов Apple. Только для CI: программы не удаляются, а прячутся.
#
#   clean-mac.sh homebrew     спрятать Homebrew и всё, что поставлено в /usr/local/bin
#   clean-mac.sh tools        спрятать инструменты разработчика Apple
#   clean-mac.sh tools-back   вернуть их — как будто человек их поставил

set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = "true" ] || { echo 'Это сценарий для CI: на своём компьютере он спрячет ваши программы.' >&2; exit 1; }

away=/private/var/tmp/clean-mac
root() { /usr/bin/sudo -n "$@"; }

hide() {
  local path
  for path in "$@"; do
    if [ -e "$path" ] || [ -L "$path" ]; then
      root mkdir -p "$away$(dirname "$path")"
      root mv "$path" "$away$path"
      echo "спрятано: $path"
    fi
  done
}

show() {
  local path
  for path in "$@"; do
    if [ -e "$away$path" ] || [ -L "$away$path" ]; then
      root rm -rf "$path"
      root mv "$away$path" "$path"
      echo "вернулось: $path"
    fi
  done
}

# Xcode у раннера несколько, и без ссылки xcode-select находит любой из них.
shopt -s nullglob
tools=(/var/db/xcode_select_link /Library/Developer/CommandLineTools /Applications/Xcode*.app)
hidden_tools=(/var/db/xcode_select_link /Library/Developer/CommandLineTools)
for path in "$away"/Applications/Xcode*.app; do hidden_tools+=("${path#"$away"}"); done
case "${1:-}" in
  homebrew) hide /opt/homebrew /usr/local/Homebrew /usr/local/Cellar /usr/local/opt /usr/local/bin /usr/local/lib/node_modules ;;
  tools) hide "${tools[@]}" ;;
  tools-back) show "${hidden_tools[@]}" ;;
  *) echo 'clean-mac.sh homebrew | tools | tools-back' >&2; exit 2 ;;
esac
