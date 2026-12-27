#!/bin/bash
#
# Установка на маке с пропадающим интернетом (CI, голый мак).
#
#   install-dead-net.sh <ветка>
#
# На каждом большом скачивании связь замирает: установщик обязан сам закончить
# внятным сообщением, а не висеть. Потом окно закрывают посреди сборки. Каждый
# повторный запуск продолжает начатое, последний — доводит до «Готово».

set -uo pipefail
branch="$1"
repo="$(cd "$(dirname "$0")/../.." && pwd)"
home="$HOME/Library/Application Support/Rujarvis"
dead=/tmp/net-dead
log=/tmp/install-dead-net.log
rm -f "$dead"

/usr/bin/python3 "$repo/scripts/qa/dead-net-proxy.py" 18080 "$dead" 12 &
proxy=$!
trap 'rm -f "$dead"; kill "$proxy" 2>/dev/null' EXIT
sleep 1
export https_proxy=http://127.0.0.1:18080 HTTPS_PROXY=http://127.0.0.1:18080 NODE_USE_ENV_PROXY=1

fail() { echo "НЕ ПРОШЛО: $1"; echo '--- конец журнала установки'; tail -40 "$log"; exit 1; }

tree() { local child; for child in $(pgrep -P "$1"); do tree "$child"; done; echo "$1"; }

# $1 — строка журнала, после которой ломаем; $2 — через сколько секунд; $3 — net, close или ctrl-c
attempt() {
  local pid start code
  : > "$log"
  # Своя группа процессов и живой SIGINT — как у команды в окне Терминала.
  /usr/bin/python3 -c 'import os, signal, sys; os.setsid(); signal.signal(signal.SIGINT, signal.SIG_DFL); os.execvp(sys.argv[1], sys.argv[1:])' \
    bash "$repo/install.sh" --branch "$branch" --notes --lecture-language en --codex --no-launch >"$log" 2>&1 </dev/null &
  pid=$!
  start=$SECONDS
  until grep -q "$1" "$log"; do
    kill -0 "$pid" 2>/dev/null || fail "установка кончилась раньше шага «$1»"
    [ $((SECONDS - start)) -lt 900 ] || fail "шаг «$1» не начался за 15 минут"
    sleep 0.3
  done
  sleep "$2"
  kill -0 "$pid" 2>/dev/null || fail "шаг «$1» успел закончиться: ломать нечего"
  if [ "$3" = close ]; then
    kill -9 $(tree "$pid") 2>/dev/null
    wait "$pid" 2>/dev/null
    echo "прошло: окно закрыто посреди шага «$1»"
    return 0
  fi
  if [ "$3" = ctrl-c ]; then
    kill -INT -- "-$pid"
    start=$SECONDS
    while kill -0 "$pid" 2>/dev/null; do
      # npm сперва докачивает начатое: на медленной сети это минуты.
      [ $((SECONDS - start)) -lt 180 ] || { kill -9 $(tree "$pid"); fail "Ctrl+C на шаге «$1» установку не остановил"; }
      sleep 0.5
    done
    wait "$pid"; code=$?
    [ "$code" -eq 130 ] || fail "после Ctrl+C на шаге «$1» код $code"
    grep -q 'Установка прервана' "$log" || fail 'после Ctrl+C не сказано, как продолжить'
    echo "прошло: Ctrl+C на шаге «$1» — остановка через $((SECONDS - start)) с"
    return 0
  fi
  touch "$dead"
  start=$SECONDS
  while kill -0 "$pid" 2>/dev/null; do
    [ $((SECONDS - start)) -lt 240 ] || { kill -9 $(tree "$pid"); fail "без интернета на шаге «$1» установка висит дольше четырёх минут"; }
    sleep 1
  done
  wait "$pid"; code=$?
  rm -f "$dead"
  grep -q 'ту же команду ещё раз' "$log" || fail "на шаге «$1» нет понятного сообщения (код $code)"
  # Без распознавания лекций установка вправе закончиться, без остального — нет.
  [ "$code" -ne 0 ] || [ "$1" = 'Распознавание лекций' ] || fail "обрыв пришёлся не на шаг «$1»: проверять нечего"
  if grep -q 'Готово\.' "$log"; then fail "без интернета на шаге «$1» установщик сказал «Готово»"; fi
  echo "прошло: «$1» без интернета — остановка через $((SECONDS - start)) с, код $code:"
  tail -5 "$log" | sed 's/^/    /'
}

attempt 'Получаю исходники' 0.5 net
attempt 'Скачиваю Node.js' 2 net
attempt 'Ставлю зависимости и собираю' 4 close
attempt 'Ставлю зависимости и собираю' 6 net
attempt 'Ставлю Codex' 2 net
attempt 'Ставлю Codex' 2 ctrl-c
attempt 'Распознавание лекций' 12 net

again() { bash "$repo/install.sh" --branch "$branch" --notes --lecture-language en --codex --no-launch >"$log" 2>&1 </dev/null; }
again || fail 'с интернетом установка не дошла до конца'
grep -q 'Готово\.' "$log" || fail 'последний запуск не сказал «Готово»'
PATH="$home/node/bin:$PATH" codex --version || fail '«Готово», а Codex не запускается'

# npm прощает недокачанную часть Codex: команда на месте, а не работает.
rm -rf "$home"/node/lib/node_modules/@openai/codex/node_modules/@openai/codex-darwin-*
if PATH="$home/node/bin:$PATH" codex --version >/dev/null 2>&1; then fail 'сломать Codex не вышло: проверять нечего'; fi
again || fail 'со сломанным Codex установка не дошла до конца'
PATH="$home/node/bin:$PATH" codex --version || fail 'повторный запуск не починил Codex'
echo 'прошло: недокачанный Codex починен повторным запуском'
grep -E 'загрузка|модель|программа' "$log" | head -5
"$home/models/whisper-gpu/runtime/bin/whisper-server" --help >/dev/null 2>&1 || fail 'сервер распознавания не запускается'
[ "$(find "$home/models/whisper-gpu" -name '*.bin' | wc -l)" -ge 2 ] || fail 'моделей не две'
[ -z "$(find "$home" -maxdepth 3 -name '*.partial' -print -quit)" ] || fail 'остались недокачанные куски'
echo 'прошло: с интернетом всё доведено до конца'

# Обновление без интернета при открытом Джарвисе: прежняя версия открывается снова.
running() { pgrep -f "$home/src/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" | head -1; }
open "$HOME/Applications/Rujarvis.app"
for _ in $(seq 30); do [ -n "$(running)" ] && break; sleep 1; done
before="$(running)"
[ -n "$before" ] || fail 'Джарвис не открылся: проверять нечего'
# Codex снова недокачан: его часть отложена в сторону, и шагу есть что качать.
mkdir -p /tmp/codex-aside
mv "$home"/node/lib/node_modules/@openai/codex/node_modules/@openai/codex-darwin-* "$HOME/.npm/_cacache" /tmp/codex-aside/
for where in 'Получаю исходники' 'Ставлю Codex'; do
  : > "$log"
  bash "$repo/install.sh" --branch "$branch" --notes --lecture-language en --codex >"$log" 2>&1 </dev/null &
  pid=$!
  until grep -q "$where" "$log" || ! kill -0 "$pid" 2>/dev/null; do sleep 0.2; done
  touch "$dead"
  wait "$pid" && fail "обновление без интернета («${where}») сказало, что всё хорошо"
  rm -f "$dead"
  grep -q 'ту же команду ещё раз' "$log" || fail "обновление без интернета («${where}») не объяснило, что делать"
  sleep 5
  after="$(running)"
  [ -n "$after" ] || fail "после сорванного обновления («${where}») Джарвис не открыт"
  [ "$after" != "$before" ] || fail 'обновление не дошло до закрытия Джарвиса: проверять нечего'
  before="$after"
  echo "прошло: обновление, интернет пропал на «${where}» — Джарвис открыт снова"
done

# Посреди сборки открывать нечего: человеку сказано, что Джарвис закрыт, и повтор его открывает.
# Пакеты и их запасы отложены в сторону: шагу есть что качать.
mkdir -p /tmp/build-aside
for part in "$home/src/node_modules" "$HOME/Library/pnpm/store" "$HOME/Library/Caches/electron" "$HOME/Library/Caches/pnpm"; do
  if [ -e "$part" ]; then mv "$part" "/tmp/build-aside/$(printf '%s' "$part" | tr '/ ' '__')"; fi
done
: > "$log"
bash "$repo/install.sh" --branch "$branch" --notes --lecture-language en >"$log" 2>&1 </dev/null &
pid=$!
until grep -q 'Ставлю зависимости и собираю' "$log" || ! kill -0 "$pid" 2>/dev/null; do sleep 0.2; done
touch "$dead"
wait "$pid" && fail 'сборка без интернета сказала, что всё хорошо'
rm -f "$dead"
[ -z "$(running)" ] || fail 'полсобранный Джарвис открыт'
grep -q 'Джарвис пока закрыт' "$log" || fail 'Джарвис закрыт, и об этом не сказано'
bash "$repo/install.sh" --branch "$branch" --notes --lecture-language en >"$log" 2>&1 </dev/null || fail 'повтор после обрыва сборки не дошёл до конца'
sleep 5
[ -n "$(running)" ] || fail 'после повтора Джарвис не открыт'
echo 'прошло: обрыв посреди сборки — сказано, что Джарвис закрыт; повтор его открыл'
