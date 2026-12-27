#!/bin/bash
#
# Установка Rujarvis на macOS одной командой.
#
#   curl -fsSL https://raw.githubusercontent.com/aisarus/Rujarvis/main/install.sh | bash
#
# Правило то же, что и у install.ps1: скрипт ставит сам, а не советует. Что бы
# у человека ни стояло — голый мак, старый Node, чужая версия pnpm — он
# доводит дело до конца и останавливается только тогда, когда сделать
# действительно нечего.
#
# Ключи:
#   --language ru|en        язык голоса и интерфейса (новая установка — ru,
#                           обновление — как в настройках)
#   --version <выпуск>      какой выпуск ставить: тег вида v0.3.0 (по умолчанию — последний)
#   --branch <ветка>        ветка для разработки и проб: ставится её вершина, а не выпуск
#   --whisper-model <имя>   модель распознавания
#   --notes                 только конспекты: без голосовых команд и рук на компьютере
#   --lecture-language <код> язык лекций (he, ru, en…) — для модели лекций
#   --codex                 поставить Codex (для подписки ChatGPT), если его нет
#   --autostart             запускать при входе в систему
#   --no-launch             не запускать после установки
#
# Bash на macOS — версии 3.2 (Apple не обновляет его из-за лицензии GPLv3),
# поэтому здесь нет ассоциативных массивов и прочего из bash 4.

set -euo pipefail

REPO_URL="https://github.com/aisarus/Rujarvis.git"
INSTALL_ROOT="$HOME/Library/Application Support/Rujarvis"
SOURCE_DIR="$INSTALL_ROOT/src"
APP_DIR="$HOME/Applications/Rujarvis.app"
AGENT_PLIST="$HOME/Library/LaunchAgents/com.rujarvis.app.plist"

# Node с nodejs.org — тем, у кого подходящего нет. Рассчитан на macOS 13.5+.
NODE_VERSION="24.24.0"
NODE_SHA256_ARM64="a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14"
NODE_SHA256_X64="584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272"

LANGUAGE=""
BRANCH=""
VERSION=""
WHISPER_MODEL=""
EDITION=""
LECTURE_LANGUAGE=""
WITH_CODEX=0
CODEX_MISSING=0
AUTOSTART=0
LAUNCH=1

# --- разговор с человеком ----------------------------------------------------

if [ -t 1 ]; then
  C_STEP=$'\033[1;36m'; C_OK=$'\033[0;32m'; C_NOTE=$'\033[0;90m'
  C_WARN=$'\033[0;33m'; C_ERR=$'\033[1;31m'; C_OFF=$'\033[0m'
else
  C_STEP=""; C_OK=""; C_NOTE=""; C_WARN=""; C_ERR=""; C_OFF=""
fi

step() { printf '\n%s==> %s%s\n' "$C_STEP" "$1" "$C_OFF"; }
ok()   { printf '    %s%s%s\n' "$C_OK" "$1" "$C_OFF"; }
note() { printf '    %s%s%s\n' "$C_NOTE" "$1" "$C_OFF"; }
warn() { printf '    %s%s%s\n' "$C_WARN" "$1" "$C_OFF"; }
die()  { printf '\n%s%s%s\n\n' "$C_ERR" "$1" "$C_OFF" >&2; exit 1; }

have() { command -v "$1" >/dev/null 2>&1; }

# Мажор версии: из «v22.22.1», «22.22.1» и «9.15.9» одинаково получаем число.
major_of() { printf '%s' "${1#v}" | cut -d. -f1; }

# --- сеть --------------------------------------------------------------------

AGAIN='Проверьте интернет и запустите ту же команду ещё раз: установка продолжится, скачанное не пропадёт.'

online() { curl -fsI --connect-timeout 10 --max-time 20 -o /dev/null https://github.com 2>/dev/null; }

# Шаг сорвался: отличить пропавший интернет от настоящей поломки.
die_step() {
  if [ "$NET_LOST" != "1" ] && online; then die "Не удалось выполнить: $1"; fi
  die "Пропал интернет, установка остановилась на шаге: $1.
$AGAIN"
}

# Сетевая команда под присмотром. git, npm и загрузка Electron на замершей связи
# молчат по пять минут; здесь интернета нет три проверки подряд — команда
# прерывается, и die_step говорит, что случилось.
NET_LOST=0
tree_of() {
  local child
  for child in $(pgrep -P "$1" 2>/dev/null || true); do tree_of "$child"; done
  printf '%s\n' "$1"
}

guard() {
  local code=0 dog lost="${TMPDIR:-/tmp}/rujarvis-net-lost-$$"
  rm -f "$lost"
  (
    me="$(exec sh -c 'echo $PPID')"
    misses=0
    while sleep "${GUARD_PAUSE:-10}" && kill -0 $$ 2>/dev/null; do
      if online; then misses=0; continue; fi
      misses=$((misses + 1))
      [ "$misses" -ge 3 ] || continue
      stuck="$(for child in $(pgrep -P $$ 2>/dev/null || true); do
        [ "$child" = "$me" ] || tree_of "$child"
      done)"
      : > "$lost"
      # npm на TERM не выходит, пока не закроются его же замершие соединения.
      kill -TERM $stuck 2>/dev/null || true
      sleep 5
      kill -KILL $stuck 2>/dev/null || true
      exit 0
    done
  ) >/dev/null 2>&1 3>&- &
  dog=$!
  "$@" || code=$?
  [ -e "$lost" ] || kill "$dog" 2>/dev/null || true
  wait "$dog" 2>/dev/null || true
  if [ -e "$lost" ] && [ "$code" -ne 0 ]; then NET_LOST=1; fi
  rm -f "$lost"
  return "$code"
}

# Скачать файл с докачкой. Замершая связь — тоже обрыв: полминуты без данных, и
# попытка начинается заново с того же места.
fetch() {
  local url="$1" to="$2" try code
  for try in 1 2 3 4 5; do
    code=0
    curl -fL --progress-bar --connect-timeout 20 --speed-limit 1024 --speed-time 30 \
      -C - -o "$to" "$url" </dev/null || code=$?
    [ "$code" -eq 0 ] && return 0
    # Сервер не продолжил с этого места: лежит не тот файл или уже целый.
    case "$code" in 22|33|36) rm -f "$to" ;; esac
    if [ "$try" -lt 5 ]; then
      note "Связь оборвалась, продолжаю (попытка $((try + 1)) из 5)…"
      sleep "${FETCH_PAUSE:-$((try * 2))}"
    fi
  done
  return 1
}

sha256_of() { shasum -a 256 "$1" 2>/dev/null | cut -d' ' -f1; }

# Файл с известной суммой. Не сошлась — лежал чужой или битый кусок: один раз
# качаем заново с нуля.
fetch_checked() {
  local url="$1" to="$2" sum="$3" round
  for round in 1 2; do
    if [ -f "$to" ] && [ "$(sha256_of "$to")" = "$sum" ]; then return 0; fi
    fetch "$url" "$to" || return 1
    if [ "$(sha256_of "$to")" = "$sum" ]; then return 0; fi
    rm -f "$to"
  done
  return 1
}

# --- git ---------------------------------------------------------------------

# /usr/bin/git на чистом маке — заглушка: он есть, но любой вызов только
# открывает окно «Установить инструменты разработчика».
git_ready() {
  local where
  where="$(command -v git)" || return 1
  if [ "$where" = /usr/bin/git ]; then xcode-select -p >/dev/null 2>&1 || return 1; fi
  git --version >/dev/null 2>&1
}

apple_window_open() { pgrep -f 'Install Command Line Developer Tools' >/dev/null 2>&1; }

ensure_git() {
  local waited=0 seen=0 closed=0 limit="${GIT_WAIT_SECONDS:-5400}"
  git_ready && return 0
  # Инструменты стоят, а git отказывается: окно Apple не поможет, причину назовёт он сам.
  if xcode-select -p >/dev/null 2>&1; then die "git не запускается: $(git --version 2>&1 | head -3)"; fi
  warn 'Нужны инструменты разработчика Apple — в них git. Сейчас откроется окно Apple.'
  warn 'Нажмите в нём «Установить» и примите условия. Это 5–20 минут; я подожду и продолжу сам.'
  xcode-select --install >/dev/null 2>&1 || true
  while ! git_ready; do
    if [ "$waited" -ge "$limit" ]; then
      die 'Инструменты разработчика Apple так и не встали. Поставьте их командой «xcode-select --install» и запустите установку снова.'
    fi
    # Окно было и пропало, а git не появился — человек его закрыл.
    if apple_window_open; then seen=1; closed=0; elif [ "$seen" = 1 ]; then closed=$((closed + 5)); fi
    if [ "$closed" -ge 60 ]; then
      die 'Окно Apple закрылось, а инструменты разработчика не поставились. Запустите ту же команду ещё раз и нажмите в окне «Установить».'
    fi
    sleep 5
    waited=$((waited + 5))
    if [ $((waited % 60)) -eq 0 ]; then note "Жду, пока Apple поставит инструменты разработчика ($((waited / 60)) мин)…"; fi
  done
}

# --- Node --------------------------------------------------------------------

# Годится ли node из PATH: мажор не ниже нужного и zstd — им сжато распознавание
# лекций, а в Node 22 он появился не с первой версии.
node_fits() {
  have node && have npm || return 1
  node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= Number(process.argv[1]) && typeof require("zlib").zstdDecompressSync === "function" ? 0 : 1)' "$1" >/dev/null 2>&1
}

# Чип, а не ответ `uname -m`: Терминал под Rosetta называет себя Intel.
mac_arch() {
  if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = "1" ]; then printf 'arm64'; else printf 'x64'; fi
}

# Положить распакованный Node в папку, где уже могут лежать поставленные через
# npm Claude Code и Codex: их не трогаем. bin/node — последним: пока его нет,
# установка не считается законченной, и повторный запуск начнёт её заново.
place_node() {
  local from="$1" to="$2" part
  mkdir -p "$to/bin" "$to/lib/node_modules"
  rm -f "$to/bin/node"
  for part in npm corepack; do
    [ -d "$from/lib/node_modules/$part" ] || continue
    rm -rf "$to/lib/node_modules/$part"
    mv "$from/lib/node_modules/$part" "$to/lib/node_modules/$part"
  done
  for part in npm npx corepack; do
    if [ -L "$from/bin/$part" ] || [ -e "$from/bin/$part" ]; then mv -f "$from/bin/$part" "$to/bin/$part"; fi
  done
  if [ -d "$from/include" ]; then rm -rf "$to/include"; mv "$from/include" "$to/include"; fi
  mv -f "$from/bin/node" "$to/bin/node"
}

install_node() {
  local arch sum name aside
  arch="$(mac_arch)"
  if [ "$arch" = arm64 ]; then sum="$NODE_SHA256_ARM64"; else sum="$NODE_SHA256_X64"; fi
  name="node-v$NODE_VERSION-darwin-$arch"
  aside="$INSTALL_ROOT/node.unpacking"
  note "Скачиваю Node.js $NODE_VERSION с nodejs.org (около 50 МБ) в папку Джарвиса."
  mkdir -p "$INSTALL_ROOT"
  if ! fetch_checked "https://nodejs.org/dist/v$NODE_VERSION/$name.tar.gz" "$INSTALL_ROOT/$name.tar.gz.partial" "$sum"; then
    die "Не удалось скачать Node.js с nodejs.org. $AGAIN"
  fi
  rm -rf "$aside"
  mkdir -p "$aside"
  tar -xzf "$INSTALL_ROOT/$name.tar.gz.partial" -C "$aside" || die 'Не распаковался Node.js. Хватает ли места на диске?'
  "$aside/$name/bin/node" --version >/dev/null 2>&1 \
    || die "Node.js $NODE_VERSION не запускается на этой macOS ($(sw_vers -productVersion 2>/dev/null || true)). Нужна macOS 13.5 или новее."
  place_node "$aside/$name" "$INSTALL_ROOT/node"
  rm -rf "$aside" "$INSTALL_ROOT/$name.tar.gz.partial"
}

# Свой Node человека, если годится; иначе — из папки Джарвиса, а нет и там — скачать.
ensure_node() {
  node_fits "$1" && return 0
  PATH="$INSTALL_ROOT/node/bin:$PATH"
  export PATH
  hash -r
  node_fits "$1" && return 0
  install_node
  hash -r
  node_fits "$1"
}

usage() {
  cat <<'HELP'
Установка Rujarvis на macOS.

  --language ru|en        язык голоса и интерфейса (новая установка — ru,
                          обновление — как в настройках)
  --version <выпуск>      какой выпуск ставить: тег вида v0.3.0 (по умолчанию — последний)
  --branch <ветка>        ветка для разработки и проб: ставится её вершина, а не выпуск
  --whisper-model <имя>   модель распознавания
  --notes                 только конспекты: без голосовых команд и рук на компьютере
  --edition full|notes    то же явно; без ключа — как в прежней установке
  --lecture-language <код> язык лекций (he, ru, en…) — для модели лекций
  --codex                 поставить Codex (для подписки ChatGPT), если его нет
  --autostart             запускать при входе в систему
  --no-launch             не запускать после установки
HELP
}

# --- разбор ключей -----------------------------------------------------------

parse_args() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --language)      LANGUAGE="${2:-ru}"; shift 2 ;;
      --branch)        BRANCH="${2:-main}"; shift 2 ;;
      --version)       VERSION="${2:-}"; shift 2 ;;
      --whisper-model) WHISPER_MODEL="${2:-}"; shift 2 ;;
      --notes)         EDITION="notes"; shift ;;
      --edition)       EDITION="${2:-}"; shift 2 ;;
      --lecture-language) LECTURE_LANGUAGE="${2:-}"; shift 2 ;;
      --codex)         WITH_CODEX=1; shift ;;
      --autostart)     AUTOSTART=1; shift ;;
      --no-launch)     LAUNCH=0; shift ;;
      -h|--help)       usage; exit 0 ;;
      *)               die "Неизвестный ключ: $1" ;;
    esac
  done

  case "$LANGUAGE" in
    ''|ru|en) ;;
    *) die "Язык должен быть ru или en, а не «${LANGUAGE}»." ;;
  esac

  if [ -n "$VERSION" ] && ! printf '%s' "$VERSION" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$'; then
    die "Выпуск — тег вида v0.3.0, а не «${VERSION}»."
  fi
  case "$EDITION" in
    ''|full|notes) ;;
    *) die "Вариант должен быть full или notes, а не «${EDITION}»." ;;
  esac
  case "$LECTURE_LANGUAGE" in
    '') ;;
    [a-z][a-z]|[a-z][a-z][a-z]) ;;
    *) die "Язык лекций — код из двух-трёх букв (he, ru, en), а не «${LECTURE_LANGUAGE}»." ;;
  esac
}

# Вариант без ключа — из настроек прежней установки: кнопка «Обновить»
# запускает этот же установщик, и вариант «только конспекты» после обновления
# не должен превратиться обратно в голосового Джарвиса. Новая установка — full.
edition_from_settings() {
  settings_file="$INSTALL_ROOT/data/settings.json"
  if [ -f "$settings_file" ] && grep -Eq '"edition"[[:space:]]*:[[:space:]]*"notes"' "$settings_file"; then
    printf 'notes'
  else
    printf 'full'
  fi
}

# --- работающий Джарвис --------------------------------------------------------
#
# Запущенный держит свой Electron, и его обновление падало бы на pnpm install.
# А если файлы и заменились, старый процесс работал бы старым кодом: запуск в
# конце упирается в одиночный экземпляр и тихо выходит — человек думает, что
# обновился.
#
# Свои процессы — только по точному пути Electron ЭТОЙ установки, не по имени:
# у человека есть и другие Electron-приложения. Гасим вместе с детьми: иначе
# MCP-серверы и сессии агента остались бы сиротами.

own_jarvis_pids() {
  local bin="${1:-$SOURCE_DIR}/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
  ps -axo pid=,comm= | while read -r pid comm; do
    if [ "$comm" = "$bin" ]; then echo "$pid"; fi
  done
}

kill_tree() {
  local child
  for child in $(pgrep -P "$1" 2>/dev/null || true); do kill_tree "$child"; done
  kill -TERM "$1" 2>/dev/null || true
}

stop_running_jarvis() {
  local src="${1:-$SOURCE_DIR}" pids pid parent waited=0
  pids=" $(own_jarvis_pids "$src" | tr '\n' ' ')"
  if [ -z "$(printf '%s' "$pids" | tr -d ' ')" ]; then return 1; fi
  for pid in $pids; do
    # Главные — те, чей родитель не из этого же списка: остальные уйдут с ними.
    parent="$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ' || true)"
    case "$pids " in *" $parent "*) continue ;; esac
    note "Закрываю работающий Джарвис (pid $pid): иначе он остаётся на старом коде."
    kill_tree "$pid"
  done
  while [ -n "$(own_jarvis_pids "$src")" ] && [ "$waited" -lt 20 ]; do sleep 1; waited=$((waited + 1)); done
  for pid in $(own_jarvis_pids "$src"); do kill -KILL "$pid" 2>/dev/null || true; done
  sleep 1
  if [ -n "$(own_jarvis_pids "$src")" ]; then
    die 'Джарвис не закрылся. Закройте его из строки меню и запустите установку снова.'
  fi
  return 0
}

# Что лежит в папке исходников: коммит прежней установки — в PREVIOUS_COMMIT,
# пусто — ставить заново.
#
# Оборванная установка: окно закрыли посреди `git clone`, и в папке остался
# обрубок. Повторный запуск падал на нём, и человеку оставалось удалять папку
# руками. В `src` лежат только исходники и сборка — данные, модели и настройки
# в соседних папках, — так что обрубок можно убрать и начать заново.
#
# Но только обрубок нашего клона: пустую папку или .git без единого коммита,
# заведённый на наш репозиторий. Своя папка установки может оказаться местом,
# где у человека уже лежит свой `src`, — его не удаляем, а останавливаемся.
previous_source() {
  local dir="$1" origin=""
  PREVIOUS_COMMIT=""
  if [ ! -e "$dir" ]; then return 0; fi
  if [ -d "$dir/.git" ]; then
    # `--git-dir`, а не `-C`: с пустым .git git пошёл бы искать репозиторий выше
    # по папкам и нашёл бы чужой — обрубок сошёл бы за целую установку.
    PREVIOUS_COMMIT="$(git --git-dir "$dir/.git" rev-parse --verify --quiet HEAD 2>/dev/null || true)"
    if [ -n "$PREVIOUS_COMMIT" ]; then return 0; fi
    origin="$(git --git-dir "$dir/.git" config --get remote.origin.url 2>/dev/null || true)"
  fi
  if [ -d "$dir" ] && { [ -z "$(ls -A "$dir" 2>/dev/null)" ] || [ "$origin" = "$REPO_URL" ]; }; then
    note "В $dir — оборванная прошлая установка. Убираю и скачиваю заново."
    rm -rf "$dir"
    return 0
  fi
  die "В $dir уже лежат файлы, и это не установка Джарвиса. Укажите другую папку установки или уберите эту сами."
}

# Отсюда начинается сама установка. Проверке дальше не нужно: она берёт
# помощников выше и зовёт их сама. Без этой двери тест запустил бы установку.
if [ "${RUJARVIS_INSTALL_TEST:-}" = "1" ]; then
  return 0 2>/dev/null || exit 0
fi

# Установка целиком лежит в функции, а зовётся последней строкой файла.
#
# Скрипт запускают через `curl … | bash`, а bash читает stdin по мере
# выполнения. Два следствия, оба тихие:
#
#   - оборвись загрузка на середине, bash выполнит начало — например,
#     `rm -rf "$APP_DIR"` — и остановится, не собрав ничего взамен;
#   - любой дочерний процесс, читающий stdin (вопрос corepack о скачивании,
#     brew, `pnpm jarvis:setup`), съест остаток текста скрипта, и установка
#     кончится посередине без единого слова об этом.
#
# С функцией bash обязан дочитать файл до последней строки, прежде чем
# выполнить хоть что-то из неё.
main() {
parse_args "$@"
# Без ловушки Ctrl+C прерывал только текущую программу, а установка шла дальше.
# Ловушка срабатывает внутри шага, у которого вывод бывает закрыт, — отсюда 3.
exec 3>&1
trap 'exec >&3 2>&3; printf "\n"; warn "Установка прервана. Чтобы продолжить, запустите ту же команду ещё раз."; exit 130' INT
[ -n "$EDITION" ] || EDITION="$(edition_from_settings)"

printf '\n  %sRujarvis%s\n' "$C_STEP" "$C_OFF"
if [ "$EDITION" = "notes" ]; then
  printf '  Конспекты лекций для macOS · Lecture notes for macOS\n\n'
else
  printf '  Голосовой ассистент для macOS · Voice assistant for macOS\n\n'
fi

[ "$(uname -s)" = "Darwin" ] || die "Этот установщик для macOS. Для Windows возьмите install.ps1."

# Homebrew установщику не нужен: на macOS старше 15 и на Intel он не ставит
# готовое, а часами собирает из исходников. Но если он у человека есть, его git
# и Node годятся — а в PATH он бывает не всегда.
brew_shellenv() {
  for candidate in /opt/homebrew/bin/brew /usr/local/bin/brew; do
    if [ -x "$candidate" ]; then
      eval "$("$candidate" shellenv)"
      return 0
    fi
  done
  return 1
}

# --- зависимости -------------------------------------------------------------

step 'Проверяю зависимости'

have brew || brew_shellenv || true

ensure_git
ok "git $(git --version | awk '{print $3}')"

# Замершая связь не должна держать git, npm и pnpm вечно.
export GIT_HTTP_LOW_SPEED_LIMIT=1000 GIT_HTTP_LOW_SPEED_TIME=60
export npm_config_fetch_timeout=60000

# --- исходники ---------------------------------------------------------------
#
# Сначала исходники, потом проверка версий Node и pnpm: нужные версии написаны
# в самом проекте (.nvmrc и packageManager), и до загрузки их неоткуда узнать.

# Обновление сорвалось — закрытый ради него Джарвис открывается снова. REOPEN
# снимается на время сборки: полсобранного открывать нечего.
WAS_RUNNING=0
REOPEN=0
reopen_on_failure() {
  local code=$?
  if [ "$code" -eq 0 ] || [ "$WAS_RUNNING" = "0" ]; then return; fi
  if [ "$REOPEN" = "1" ]; then
    note 'Открываю Джарвиса снова.'
    open "$APP_DIR" || true
  else
    note 'Джарвис пока закрыт: обновление остановилось на середине. Он откроется, когда установка дойдёт до конца.'
  fi
}
trap reopen_on_failure EXIT

if stop_running_jarvis; then
  if [ "$LAUNCH" = "1" ] && [ -d "$APP_DIR" ]; then WAS_RUNNING=1; fi
  REOPEN="$WAS_RUNNING"
  if [ "$LAUNCH" = "1" ]; then ok 'Работающий Джарвис закрыт; после установки он запустится заново.'
  else ok 'Работающий Джарвис закрыт; после установки запустите его ярлыком.'; fi
fi

# Последний выпуск на GitHub: старший тег вида v1.2.3; выпусков нет или GitHub
# не ответил — пусто.
#
# Ставится выпуск, а не вершина main: в main попадает работа, которую ещё
# никто не проверил вживую, и сломанный коммит ломал бы каждого, кто поставил
# или обновил Джарвиса в тот же час. Сортировка — по числам (`sort -t. -n`),
# а не `sort -V`: его на старых macOS нет.
latest_release() {
  git ls-remote --tags --refs "$REPO_URL" 'v*' 2>/dev/null \
    | sed -n 's#.*refs/tags/v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)$#\1#p' \
    | sort -t. -k1,1n -k2,2n -k3,3n \
    | tail -n 1 \
    | sed 's/^/v/'
}

step 'Получаю исходники'

# Что ставим: названный выпуск, названная ветка или — по умолчанию — последний выпуск.
REF=""
if [ -n "$VERSION" ]; then
  REF="$VERSION"
elif [ -z "$BRANCH" ]; then
  REF="$(latest_release || true)"
  if [ -z "$REF" ]; then
    BRANCH="main"
    note 'Выпусков на GitHub пока нет (или он не ответил) — ставлю вершину ветки main.'
  fi
fi
if [ -n "$REF" ]; then WHAT="выпуск $REF"; else WHAT="ветка $BRANCH"; fi

PREVIOUS_BRANCH=""
previous_source "$SOURCE_DIR"
if [ -n "$PREVIOUS_COMMIT" ]; then
  PREVIOUS_BRANCH="$(git -C "$SOURCE_DIR" symbolic-ref --quiet --short HEAD 2>/dev/null || true)"
fi

if [ -n "$PREVIOUS_COMMIT" ]; then
  note "Обновляю $SOURCE_DIR ($WHAT)"
  # Повторный запуск обязан довести до нужной версии, а не умереть на полпути.
  #
  # `checkout` падает с «would be overwritten», если в папке остались чужие
  # правки — а они там появляются сами: сборка, скачанные модели, случайно
  # тронутый файл. Установщик — не место для разбора чужих изменений, но и
  # молчать нельзя: если человек правил код сам, он должен узнать, куда это
  # уехало, а не обнаружить потерю потом.
  if ! git -C "$SOURCE_DIR" diff --quiet || ! git -C "$SOURCE_DIR" diff --cached --quiet; then
    stash_name="rujarvis-install-$(date +%Y%m%d-%H%M%S)"
    warn "В $SOURCE_DIR есть изменения. Убираю их в git stash: $stash_name"
    warn 'Вернуть: git -C "'"$SOURCE_DIR"'" stash list, затем git stash pop.'
    git -C "$SOURCE_DIR" stash push -m "$stash_name" >/dev/null 2>&1 || true
  fi
  if [ -n "$REF" ]; then
    guard git -C "$SOURCE_DIR" fetch --no-tags origin "+refs/tags/$REF:refs/tags/$REF"     || die_step 'скачать исходники с GitHub'
    # Установка новее выпуска (стояла на вершине main до первых выпусков) —
    # назад не ставим: данные новой версии старая может не понять.
    mine="$(git -C "$SOURCE_DIR" log -1 --format=%ct HEAD 2>/dev/null || echo 0)"
    theirs="$(git -C "$SOURCE_DIR" log -1 --format=%ct "refs/tags/$REF" 2>/dev/null || echo 0)"
    if [ -z "$VERSION" ] && [ "$mine" -gt "$theirs" ]; then
      note "Установленная версия новее выпуска $REF — оставляю её. Поставить именно выпуск: --version $REF"
    else
      git -C "$SOURCE_DIR" checkout --detach "refs/tags/$REF" >/dev/null 2>&1     || die 'Не удалось выполнить: git checkout'
      git -C "$SOURCE_DIR" reset --hard "refs/tags/$REF" >/dev/null     || die 'Не удалось выполнить: git reset'
    fi
  else
    # Клон делается с `--depth 1 --branch`, а это подразумевает
    # `--single-branch`: обычный `fetch origin <ветка>` не заводит
    # `origin/<ветка>`, и `checkout` падал с «pathspec did not match» — сменить
    # ветку без удаления папки было нельзя. Refspec заводит ссылку явно, а
    # `checkout -B` переводит на неё; отдельный `pull` после этого не нужен.
    guard git -C "$SOURCE_DIR" fetch origin "+refs/heads/$BRANCH:refs/remotes/origin/$BRANCH"     || die_step 'скачать исходники с GitHub'
    git -C "$SOURCE_DIR" checkout -B "$BRANCH" "origin/$BRANCH"     || die 'Не удалось выполнить: git checkout'
    # Вершина ветки, а не «что-то из неё»: между fetch и checkout ничего не
    # пропало, и человек получает ровно то, что лежит в origin сейчас.
    git -C "$SOURCE_DIR" reset --hard "origin/$BRANCH" >/dev/null     || die 'Не удалось выполнить: git reset'
  fi
else
  mkdir -p "$INSTALL_ROOT"
  # `--branch` принимает и тег: клон встаёт прямо на выпуск.
  guard git clone --depth 1 --branch "${REF:-$BRANCH}" "$REPO_URL" "$SOURCE_DIR" || die_step 'скачать исходники с GitHub'
fi
[ -f "$SOURCE_DIR/app/main.ts" ] \
  || die "В «${WHAT}» нет приложения Rujarvis (app/main.ts). Укажите выпуск через --version или ветку через --branch."
NEW_COMMIT="$(git -C "$SOURCE_DIR" rev-parse HEAD)"
ok "Исходники: $SOURCE_DIR"

# --- версия Node -------------------------------------------------------------
#
# Годится закреплённый в проекте мажор и всё, что новее.

wanted_node="$(tr -d ' \t\r\n' < "$SOURCE_DIR/.nvmrc" 2>/dev/null || true)"
ensure_node "$(major_of "${wanted_node:-$NODE_VERSION}")" \
  || die "Не удалось поставить Node.js. Поставьте его с https://nodejs.org и запустите установщик снова."
ok "Node.js $(node --version)"

# --- версия pnpm -------------------------------------------------------------
#
# Порядок тот же, что и на Windows, и по той же причине: corepack кладёт свою
# заглушку рядом с Node и без прав на эту папку получает отказ. npm ставит
# туда, куда человеку писать можно, и прав не просит — значит он первый.
#
# Версию спрашиваем В ПАПКЕ ПРОЕКТА: pnpm 10 и новее читает packageManager из
# package.json и подменяет себя нужной версией, но только изнутри проекта.

wanted_pnpm="$(node -p "(require('$SOURCE_DIR/package.json').packageManager||'').split('@').pop()" 2>/dev/null || true)"
if [ -n "$wanted_pnpm" ]; then
  wanted_pnpm_major="$(major_of "$wanted_pnpm")"

  pnpm_version_here() {
    have pnpm || return 1
    ( cd "$SOURCE_DIR" && pnpm --version 2>/dev/null ) | tr -d ' \r\n'
  }

  current_pnpm="$(pnpm_version_here || true)"
  if [ -n "$current_pnpm" ] && [ "$(major_of "$current_pnpm")" = "$wanted_pnpm_major" ]; then
    ok "pnpm $current_pnpm"
  else
    if [ -n "$current_pnpm" ]; then
      note "Установлен pnpm $current_pnpm, нужен $wanted_pnpm."
    else
      note "pnpm не найден, нужен $wanted_pnpm."
    fi

    note 'Ставлю pnpm через npm.'
    guard npm install -g "pnpm@$wanted_pnpm" >/dev/null 2>&1 || true
    if [ "$NET_LOST" = "1" ]; then die_step "поставить pnpm $wanted_pnpm"; fi
    current_pnpm="$(pnpm_version_here || true)"

    if [ -z "$current_pnpm" ] || [ "$(major_of "$current_pnpm")" != "$wanted_pnpm_major" ]; then
      note 'npm не справился — пробую corepack.'
      corepack enable >/dev/null 2>&1 || true
      corepack prepare "pnpm@$wanted_pnpm" --activate >/dev/null 2>&1 || true
      current_pnpm="$(pnpm_version_here || true)"
    fi

    if [ -z "$current_pnpm" ] || [ "$(major_of "$current_pnpm")" != "$wanted_pnpm_major" ]; then
      # Последний путь: своя папка, куда писать можно точно. Так установка
      # переживает Node, поставленный из pkg в /usr/local под root.
      note 'Ставлю pnpm в папку Джарвиса — туда писать можно без прав.'
      npm_config_prefix="$INSTALL_ROOT/node" npm install -g "pnpm@$wanted_pnpm" >/dev/null 2>&1 || true
      PATH="$INSTALL_ROOT/node/bin:$PATH"
      export PATH
      current_pnpm="$(pnpm_version_here || true)"
    fi

    [ -n "$current_pnpm" ] && [ "$(major_of "$current_pnpm")" = "$wanted_pnpm_major" ] \
      || { online || die_step "поставить pnpm $wanted_pnpm"; die "Нужен pnpm $wanted_pnpm, а pnpm отвечает «${current_pnpm:-ничего}».

Выполните вручную и запустите установщик снова:

    npm install -g pnpm@$wanted_pnpm
    pnpm --version"; }

    ok "pnpm $current_pnpm"
  fi
fi

# --- сборка ------------------------------------------------------------------

step 'Ставлю зависимости и собираю'
# Прежняя версия запоминается: новая не собралась — возвращаемся на неё.
# Раньше после неудачной сборки исходники оставались новыми, а сборки не было
# никакой: Джарвис не запускался вовсе, пока кто-нибудь не починит main.
mkdir -p "$INSTALL_ROOT/update"
[ -n "$PREVIOUS_COMMIT" ] && printf '%s\n' "$PREVIOUS_COMMIT" > "$INSTALL_ROOT/update/previous-version.txt"
build_app() { ( cd "$SOURCE_DIR" && pnpm install --frozen-lockfile && pnpm build ); }
REOPEN=0
if ! guard build_app; then
  if [ -z "$PREVIOUS_COMMIT" ] || [ "$PREVIOUS_COMMIT" = "$NEW_COMMIT" ]; then
    die_step 'скачать составные части и собрать приложение'
  fi
  warn 'Новая версия не собралась.'
  warn "Возвращаю прежнюю версию ($(printf '%s' "$PREVIOUS_COMMIT" | cut -c1-7)) и собираю её."
  if [ -n "$PREVIOUS_BRANCH" ]; then
    git -C "$SOURCE_DIR" checkout -f -B "$PREVIOUS_BRANCH" "$PREVIOUS_COMMIT" >/dev/null 2>&1 || die 'Не удалось вернуть прежнюю версию: git checkout'
  else
    git -C "$SOURCE_DIR" checkout -f --detach "$PREVIOUS_COMMIT" >/dev/null 2>&1 || die 'Не удалось вернуть прежнюю версию: git checkout'
  fi
  build_app || die 'Не собралась и прежняя версия. Запустите установщик ещё раз.'
  ok 'Прежняя версия собрана и работает как раньше.'
  # Программа в ~/Applications указывает на те же исходники — её и запускаем.
  if [ "$LAUNCH" = "1" ] && [ -d "$APP_DIR" ]; then open "$APP_DIR" || true; fi
  WAS_RUNNING=0
  die 'Обновление не удалось: новая версия не собралась. Возвращена прежняя версия — Джарвис работает как раньше.'
fi
ok 'Приложение собрано.'
REOPEN="$WAS_RUNNING"

# Запасной браузер, если своего на машине нет.
#
# Вкладками Джарвис водит через Playwright, а тот ведёт Chromium: Edge, Chrome
# или свою сборку. На маке Edge и Chrome есть не всегда — у многих там один
# Safari, а его Playwright так не возьмёт: это WebKit, не Chromium. Без
# запасной сборки вкладки на таком маке не открылись бы вовсе.
#
# Скачивание не обязательное: Edge или Chrome, если они есть, берутся первыми,
# и тогда это просто лежит про запас. Поэтому неудача здесь не валит установку
# — но и молчать о ней нельзя.
#
# Конспектору вкладки не нужны: он не водит браузер.
if [ "$EDITION" = "notes" ]; then
  note 'Запасной браузер не кладу: варианту «только конспекты» он не нужен.'
else
  step 'Кладу запасной браузер'
  if ( cd "$SOURCE_DIR" && pnpm exec playwright install chromium ); then
    ok 'Запасной браузер на месте.'
  else
    warn 'Запасной браузер не скачался. Вкладки будут работать, только если есть Chrome или Edge.'
  fi
fi

# Codex — для тех, у кого подписка ChatGPT, а не Claude: конспект, «Учёбу» и
# документы он пишет так же. Человек не из IT не должен ставить его сам
# командой npm. Ставится туда же, куда npm ставит всё, а без прав на эту
# папку — в папку Джарвиса: её ярлык и так кладёт в PATH. Войти — кнопкой
# «Войти» в мастере первого запуска: вход — разговор человека с OpenAI.
if [ "$WITH_CODEX" = "1" ]; then
  step 'Ставлю Codex'
  PATH="$INSTALL_ROOT/node/bin:$PATH"
  export PATH
  # Есть команда — ещё не есть Codex: npm прощает недокачанную часть под эту
  # платформу, и codex остаётся на месте, но не запускается.
  codex_version() { codex --version 2>/dev/null | head -1; }
  codex_now="$(codex_version || true)"
  if [ -n "$codex_now" ]; then
    ok "Codex уже есть: $codex_now"
  else
    guard npm install -g @openai/codex </dev/null >/dev/null 2>&1 || true
    hash -r
    codex_now="$(codex_version || true)"
    if [ -z "$codex_now" ] && [ "$NET_LOST" != "1" ]; then
      npm_config_prefix="$INSTALL_ROOT/node" guard npm install -g @openai/codex </dev/null >/dev/null 2>&1 || true
      hash -r
      codex_now="$(codex_version || true)"
    fi
    if [ -n "$codex_now" ]; then
      ok "Codex: $codex_now"
      note 'Войти: при первом запуске, шаг «Claude Code или Codex» → «Войти» у Codex (вход через ChatGPT в браузере).'
    else
      if [ "$NET_LOST" = "1" ] || ! online; then die_step 'поставить Codex'; fi
      CODEX_MISSING=1
      warn 'Codex не поставился.'
    fi
  fi
fi

if [ "$EDITION" = "notes" ]; then step 'Настраиваю вариант «только конспекты»'; else step 'Скачиваю модели речи'; fi
if [ -n "$WHISPER_MODEL" ]; then
  ( cd "$SOURCE_DIR" && pnpm jarvis:setup -- ${LANGUAGE:+--language "$LANGUAGE"} --edition "$EDITION" --model "$WHISPER_MODEL" ) \
    || die_step 'jarvis:setup'
else
  ( cd "$SOURCE_DIR" && pnpm jarvis:setup -- ${LANGUAGE:+--language "$LANGUAGE"} --edition "$EDITION" ) \
    || die_step 'jarvis:setup'
fi

# Распознавание лекций: готовая сборка whisper.cpp (на Apple Silicon она считает
# через Metal) и модель для лекций. Без него конспект только пишет звук —
# расшифровать нечем. Конспектору оно нужно всегда, полному Джарвису — когда
# назван язык лекций. Не поставилось — установка не срывается, а говорит, как
# повторить: приложение работает и без него.
#
# Язык не назван — его не передаём: `jarvis:lecture-model` возьмёт язык лекций
# из настроек (пусто — язык интерфейса). «Обновить» запускает установщик без
# ключа, и подставь мы здесь язык интерфейса — у человека с лекциями на иврите
# обновление молча переключило бы слух на русский.
LECTURES_MISSING=0
if [ -n "$LECTURE_LANGUAGE" ] || [ "$EDITION" = "notes" ]; then
  step 'Распознавание лекций'
  if ( cd "$SOURCE_DIR" && pnpm jarvis:gpu-stt && pnpm jarvis:lecture-model ${LECTURE_LANGUAGE:+-- "$LECTURE_LANGUAGE"} ) </dev/null; then
    ok 'Распознавание лекций поставлено.'
  else
    LECTURES_MISSING=1
    warn 'Распознавание лекций не поставилось — причина строкой выше.'
  fi
fi

# --- ярлык -------------------------------------------------------------------
#
# На macOS ярлык — это папка .app. Внутри скрипт, который зовёт Electron с
# точкой входа: так же, как ярлык в меню «Пуск» на Windows.

step 'Создаю ярлык'

# Строку человек увидит в системном запросе микрофона: она должна говорить,
# зачем микрофон именно этому варианту.
if [ "$EDITION" = "notes" ]; then
  MIC_REASON='Rujarvis записывает лекцию, когда вы нажимаете «Конспект».'
else
  MIC_REASON='Rujarvis слушает голосовые команды.'
fi

ELECTRON_BIN="$SOURCE_DIR/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
ENTRY="$SOURCE_DIR/dist/app/main.cjs"
[ -x "$ELECTRON_BIN" ] || die "Electron не найден: $ELECTRON_BIN. Запустите установщик снова."

rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"

cat > "$APP_DIR/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Rujarvis</string>
  <key>CFBundleDisplayName</key><string>Rujarvis</string>
  <key>CFBundleIdentifier</key><string>com.rujarvis.app</string>
  <key>CFBundleExecutable</key><string>Rujarvis</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>LSUIElement</key><true/>
  <key>NSMicrophoneUsageDescription</key>
  <string>$MIC_REASON</string>
  <!--
    Apple Events — это весь драйвер рабочего стола на маке.
    Список окон, подъём, нажатия, ввод, чтение элементов и вождение Safari идут
    через osascript, а это Apple Events. Без объяснения в Info.plist macOS
    отказывает и делает это тихо: ни окна, ни ошибки — просто ничего не
    происходит. Строку человек увидит в системном запросе, и она должна
    объяснять, зачем это нужно.
  -->
  <key>NSAppleEventsUsageDescription</key>
  <string>Rujarvis управляет окнами и программами по вашим голосовым командам.</string>
</dict>
</plist>
PLIST

# PATH у приложения из Finder и из автозапуска — /usr/bin:/bin:/usr/sbin:/sbin,
# без папки Джарвиса, Homebrew и npm. Тогда нет node — а на нём хук красных линий, — и не
# запускаются Codex и Claude Code, поставленные через npm: это скрипты
# «#!/usr/bin/env node», и они падают с «env: node: No such file». Ярлык
# дописывает папки сам: ту, где node нашёл установщик, и обычные места
# менеджеров. Только существующие и только те, которых в PATH ещё нет.
NODE_DIR="$(dirname "$(command -v node)")"

cat > "$APP_DIR/Contents/MacOS/Rujarvis" <<LAUNCHER
#!/bin/bash
# Ярлык Rujarvis. Путь к pnpm сюда не нужен: приложение уже собрано.
# Последняя папка списка оказывается первой в PATH.
for d in "\$HOME/.bun/bin" "\$HOME/.volta/bin" "\$HOME/.npm-global/bin" "\$HOME/.local/bin" \\
         /usr/local/bin /opt/homebrew/sbin /opt/homebrew/bin "$INSTALL_ROOT/node/bin" "$NODE_DIR"; do
  case ":\$PATH:" in *":\$d:"*) ;; *) if [ -d "\$d" ]; then PATH="\$d:\$PATH"; fi ;; esac
done
export PATH
exec "$ELECTRON_BIN" "$ENTRY" "\$@"
LAUNCHER
chmod +x "$APP_DIR/Contents/MacOS/Rujarvis"

# Значок: из png делаем icns штатными средствами системы, без лишних программ.
if [ -f "$SOURCE_DIR/resources/icon.png" ] && have sips && have iconutil; then
  iconset="$(mktemp -d)/icon.iconset"
  mkdir -p "$iconset"
  for size in 16 32 128 256 512; do
    sips -z "$size" "$size" "$SOURCE_DIR/resources/icon.png" \
      --out "$iconset/icon_${size}x${size}.png" >/dev/null 2>&1 || true
    sips -z "$((size * 2))" "$((size * 2))" "$SOURCE_DIR/resources/icon.png" \
      --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null 2>&1 || true
  done
  iconutil -c icns "$iconset" -o "$APP_DIR/Contents/Resources/icon.icns" >/dev/null 2>&1 || true
  rm -rf "$(dirname "$iconset")"
fi

ok "Ярлык: $APP_DIR"

if [ "$AUTOSTART" = "1" ]; then
  mkdir -p "$(dirname "$AGENT_PLIST")"
  cat > "$AGENT_PLIST" <<AGENT
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.rujarvis.app</string>
  <key>ProgramArguments</key>
  <array>
    <string>$APP_DIR/Contents/MacOS/Rujarvis</string>
  </array>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
AGENT
  ok 'Запуск при входе включён.'
fi

# --- итог --------------------------------------------------------------------

if [ "$LECTURES_MISSING" = "1" ]; then
  printf '\n  %sПочти готово: нет распознавания лекций.%s\n' "$C_WARN" "$C_OFF"
  printf '  Без него лекция запишется, но конспекта не будет. %s\n\n' "$AGAIN"
elif [ "$CODEX_MISSING" = "1" ]; then
  printf '\n  %sПочти готово: не поставился Codex.%s\n' "$C_WARN" "$C_OFF"
  printf '  Без него лекция запишется и расшифруется, но конспекта не будет.\n'
  printf '  Поставить: при первом запуске, шаг «Claude Code или Codex» → «Установить» у Codex,\n'
  printf '  или запустите ту же команду ещё раз.\n\n'
else
  printf '\n  %sГотово.%s\n\n' "$C_OK" "$C_OFF"
fi
if [ "$EDITION" = "notes" ]; then
  printf '  Rujarvis живёт в строке меню. При первом запуске он проведёт по настройке:\n'
  printf '  язык лекций, вход в Claude Code или Codex, проверка микрофона.\n'
  printf '  На паре нажмите «● Конспект» на плашке.\n\n'
else
  printf '  Rujarvis живёт в строке меню. При первом запуске он проведёт по настройке:\n'
  printf '  вход в Claude Code, проверка микрофона — и можно говорить.\n\n'
fi
printf '  Папка Джарвиса: %s\n' "$INSTALL_ROOT"
printf '  Лог:            %s\n' "$INSTALL_ROOT/logs/jarvis.log"
printf '\n'
if [ "$EDITION" != "notes" ]; then
  note 'Управление окнами на маке спросит два разрешения в «Конфиденциальности»:'
  note '«Универсальный доступ» — окна, мышь, клавиши; «Запись экрана» — снимки.'
  note 'Без первого нажатия не падают, а молча ничего не делают.'
  printf '\n'
fi
note 'Микрофон macOS спросит один раз — разрешение будет записано на Electron:'
note 'приложение запускается его двоичным файлом, своей подписи у сборки пока нет.'
printf '\n'

# Ярлык на Рабочий стол.
#
# Папку ~/Applications маковод открывает не каждый день, а первый запуск должен
# быть очевидным: человек только что поставил программу и ищет её глазами.
# Псевдоним (alias) через Finder, а не symlink: symlink на .app Finder
# показывает файлом со сломанным значком, а alias — настоящей программой.
desktop_dir="$HOME/Desktop"
if [ -d "$desktop_dir" ]; then
  if osascript -e 'on run {appPath, deskPath}' \
    -e 'tell application "Finder"' \
    -e 'set src to POSIX file appPath as alias' \
    -e 'set dst to POSIX file deskPath as alias' \
    -e 'if exists (file "Rujarvis" of dst) then delete (file "Rujarvis" of dst)' \
    -e 'make new alias file at dst to src with properties {name:"Rujarvis"}' \
    -e 'end tell' \
    -e 'end run' "$APP_DIR" "$desktop_dir" >/dev/null 2>&1; then
    ok "Ярлык на Рабочем столе: $desktop_dir/Rujarvis"
  else
    # Finder мог быть не запущен или отказать в Apple Events. Тогда symlink:
    # выглядит хуже, но открывает то же самое.
    if ln -sfn "$APP_DIR" "$desktop_dir/Rujarvis.app"; then
      ok "Ярлык на Рабочем столе: $desktop_dir/Rujarvis.app"
    else
      warn "Не вышло положить ярлык на Рабочий стол. Программа здесь: $APP_DIR"
    fi
  fi
fi

if [ "$LAUNCH" = "1" ]; then
  open "$APP_DIR" || true
fi
}

main "$@"
