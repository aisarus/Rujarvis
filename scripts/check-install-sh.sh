#!/bin/bash
#
# Проверка install.sh: разбор синтаксиса и тесты чистых функций.
#
#   bash scripts/check-install-sh.sh
#
# Сам путь установки не выполняется: install.sh подключается с
# RUJARVIS_INSTALL_TEST=1 и отдаёт управление сразу после определения
# помощников. Поэтому проверку можно гонять на любой платформе с bash — и
# нужно: macOS у автора под рукой нет, а отправлять туда непроверенный
# установщик нечестно.

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$ROOT/install.sh"

failures=0
check() {
  # $1 — что проверяем, $2 — «да» или пусто.
  if [ -n "${2:-}" ]; then
    printf '  ok   %s\n' "$1"
  else
    printf '  FAIL %s\n' "$1"
    failures=$((failures + 1))
  fi
}

# --- синтаксис ---------------------------------------------------------------

if bash -n "$SCRIPT"; then
  printf 'install.sh: синтаксис в порядке\n'
else
  printf 'install.sh: синтаксические ошибки\n' >&2
  exit 1
fi

# bash 3.2 на маке приклеивает русскую букву и «»» к имени переменной.
glued="$(LC_ALL=C grep -nE '\$[A-Za-z_][A-Za-z0-9_]*[^[:print:][:space:]]' "$SCRIPT" "$ROOT/scripts/qa/install-dead-net.sh" | LC_ALL=C grep -vE '^[^#]*:[0-9]+:[[:space:]]*#')"
check 'имя переменной не слипается с кириллицей' "$([ -z "$glued" ] && printf 'да')"
[ -z "$glued" ] || printf '%s\n' "$glued"

# --- помощники ---------------------------------------------------------------
# Подключаем без запуска установки.

RUJARVIS_INSTALL_TEST=1
export RUJARVIS_INSTALL_TEST
# shellcheck source=/dev/null
. "$SCRIPT"
set +e  # install.sh включает set -e для себя; проверке он мешает

check 'мажор из версии с v' "$([ "$(major_of 'v22.22.1')" = '22' ] && printf 'да')"
check 'мажор из версии без v' "$([ "$(major_of '9.15.9')" = '9' ] && printf 'да')"
check 'мажор из одного числа' "$([ "$(major_of '24')" = '24' ] && printf 'да')"

# --- разбор ключей -----------------------------------------------------------

check 'язык не назван — обновление его не меняет' "$([ -z "$LANGUAGE" ] && grep -qF -- '${LANGUAGE:+--language "$LANGUAGE"} --edition' "$SCRIPT" && printf 'да')"
# Без ключей ставится последний выпуск: ни ветка, ни выпуск не названы.
check 'по умолчанию — выпуск, ветка не задана' "$([ -z "$BRANCH" ] && [ -z "$VERSION" ] && printf 'да')"
check 'по умолчанию без автозапуска' "$([ "$AUTOSTART" = '0' ] && printf 'да')"
check 'по умолчанию запускает после установки' "$([ "$LAUNCH" = '1' ] && printf 'да')"

(
  parse_args --language en --branch проба --whisper-model whisper-base --autostart --no-launch
  [ "$LANGUAGE" = 'en' ] && [ "$BRANCH" = 'проба' ] && [ "$WHISPER_MODEL" = 'whisper-base' ] \
    && [ "$AUTOSTART" = '1' ] && [ "$LAUNCH" = '0' ]
) >/dev/null 2>&1
check 'ключи разбираются все сразу' "$([ $? -eq 0 ] && printf 'да')"

( parse_args --language de ) >/dev/null 2>&1
check 'чужой язык отклоняется' "$([ $? -ne 0 ] && printf 'да')"

( parse_args --выдумка ) >/dev/null 2>&1
check 'неизвестный ключ отклоняется' "$([ $? -ne 0 ] && printf 'да')"

( parse_args --version v1.2.3; [ "$VERSION" = 'v1.2.3' ] && [ -z "$BRANCH" ] ) >/dev/null 2>&1
check 'выпуск называется ключом --version' "$([ $? -eq 0 ] && printf 'да')"

( parse_args --version 1.2 ) >/dev/null 2>&1
check 'выпуск не вида v1.2.3 отклоняется' "$([ $? -ne 0 ] && printf 'да')"

# Шапка файла — комментарии: строка без # выполнялась бы как команда.
check 'в шапке нет строк без #' "$(sed -n '2,/^set -euo/p' "$SCRIPT" | grep -v -E '^(#|set -euo|$)' | grep -q . || printf 'да')"

# --- папка исходников: обрубок нашего клона убирается, чужое — нет -----------
# Своя папка установки может указать туда, где у человека уже лежит свой `src`.

src_probe="$(mktemp -d)"
git_quiet() { git "$@" >/dev/null 2>&1; }

( previous_source "$src_probe/none" >/dev/null; [ -z "$PREVIOUS_COMMIT" ] )
check 'нет папки исходников — ставить заново' "$([ $? -eq 0 ] && printf 'да')"

mkdir "$src_probe/empty"
( previous_source "$src_probe/empty" >/dev/null; [ -z "$PREVIOUS_COMMIT" ] && [ ! -e "$src_probe/empty" ] )
check 'пустая папка исходников убирается' "$([ $? -eq 0 ] && printf 'да')"

git_quiet init -q "$src_probe/stub"; git_quiet -C "$src_probe/stub" remote add origin "$REPO_URL"
( previous_source "$src_probe/stub" >/dev/null; [ -z "$PREVIOUS_COMMIT" ] && [ ! -e "$src_probe/stub" ] )
check 'обрубок нашего клона (.git без коммитов) убирается' "$([ $? -eq 0 ] && printf 'да')"

git_quiet init -q "$src_probe/alien"; git_quiet -C "$src_probe/alien" remote add origin 'https://example.com/someone/else.git'
( previous_source "$src_probe/alien" ) >/dev/null 2>&1
check 'чужой пустой репозиторий не удаляется, установка останавливается' "$([ $? -ne 0 ] && [ -d "$src_probe/alien/.git" ] && printf 'да')"

mkdir "$src_probe/own"; printf 'не трогать\n' > "$src_probe/own/thesis.txt"
( previous_source "$src_probe/own" ) >/dev/null 2>&1
check 'папка с файлами человека не удаляется, установка останавливается' "$([ $? -ne 0 ] && [ -f "$src_probe/own/thesis.txt" ] && printf 'да')"

git_quiet init -q "$src_probe/installed"
git_quiet -C "$src_probe/installed" -c user.name=check -c user.email=check@example.com commit -q --allow-empty -m probe
installed_head="$(git -C "$src_probe/installed" rev-parse HEAD)"
check 'целая установка отдаёт свой коммит и остаётся на месте' \
  "$( ( previous_source "$src_probe/installed" >/dev/null; [ "$PREVIOUS_COMMIT" = "$installed_head" ] && [ -d "$src_probe/installed/.git" ] ) && printf 'да')"

rm -rf "$src_probe"

check 'подсказка перечисляет ключи' \
  "$(usage 2>/dev/null | grep -q -- '--autostart' && usage 2>/dev/null | grep -q -- '--notes' && printf 'да')"

# --- вариант «только конспекты» ----------------------------------------------

check 'по умолчанию вариант не назван' "$([ -z "$EDITION" ] && printf 'да')"

( parse_args --notes --lecture-language he; [ "$EDITION" = 'notes' ] && [ "$LECTURE_LANGUAGE" = 'he' ] ) >/dev/null 2>&1
check '--notes и язык лекций разбираются' "$([ $? -eq 0 ] && printf 'да')"

( parse_args --codex; [ "$WITH_CODEX" = '1' ] ) >/dev/null 2>&1
check '--codex разбирается' "$([ $? -eq 0 ] && printf 'да')"
check 'по умолчанию Codex не ставится' "$([ "$WITH_CODEX" = '0' ] && printf 'да')"

( parse_args --edition full; [ "$EDITION" = 'full' ] ) >/dev/null 2>&1
check '--edition full разбирается' "$([ $? -eq 0 ] && printf 'да')"

( parse_args --edition всё ) >/dev/null 2>&1
check 'чужой вариант отклоняется' "$([ $? -ne 0 ] && printf 'да')"

# Язык лекций уходит в команду pnpm: ничего, кроме кода языка, туда не пускаем.
( parse_args --lecture-language 'he; rm' ) >/dev/null 2>&1
check 'язык лекций — только код из букв' "$([ $? -ne 0 ] && printf 'да')"

# Обновление — это повторный запуск установщика без ключей. Вариант обязан
# пережить его: иначе конспектор после «Обновить» стал бы голосовым Джарвисом.
probe_root="$(mktemp -d)"
check 'без настроек — Джарвис целиком' \
  "$( INSTALL_ROOT="$probe_root"; [ "$(edition_from_settings)" = 'full' ] && printf 'да')"
mkdir -p "$probe_root/data"
printf '{\n  "language": "ru",\n  "edition": "notes"\n}\n' > "$probe_root/data/settings.json"
check 'вариант берётся из прежней установки' \
  "$( INSTALL_ROOT="$probe_root"; [ "$(edition_from_settings)" = 'notes' ] && printf 'да')"
rm -rf "$probe_root"

check 'вариант доходит до jarvis:setup' \
  "$(grep -qF -- '"$LANGUAGE"} --edition "$EDITION"' "$SCRIPT" && printf 'да')"

# --- правила, которые стоили живых прогонов ----------------------------------
#
# Их не вызвать функцией: они живут в порядке шагов установки. Но забыть их
# дороже, чем проверить текстом.

npm_line="$(grep -n 'npm install -g "pnpm@' "$SCRIPT" | head -1 | cut -d: -f1)"
corepack_line="$(grep -n 'corepack prepare' "$SCRIPT" | head -1 | cut -d: -f1)"
check 'npm пробуют раньше corepack: corepack просит прав' \
  "$([ -n "$npm_line" ] && [ -n "$corepack_line" ] && [ "$npm_line" -lt "$corepack_line" ] && printf 'да')"

check 'версию pnpm спрашивают в папке проекта' \
  "$(grep -q 'cd "$SOURCE_DIR" && pnpm --version' "$SCRIPT" && printf 'да')"

check 'есть запасная установка pnpm в свою папку' \
  "$(grep -q 'npm_config_prefix=' "$SCRIPT" && printf 'да')"

check 'установщик не зовёт sudo' \
  "$(! grep -qE '^[^#]*\bsudo\b' "$SCRIPT" && printf 'да')"

# Homebrew на macOS до 15 и на Intel собирает из исходников часами, а на голом
# маке без пароля не ставится вовсе.
check 'установщик ничего не ставит через Homebrew' \
  "$(! grep -qE '^[^#]*(brew (install|upgrade)|Homebrew/install)' "$SCRIPT" && printf 'да')"

# --- скачивание: обрыв, чужой файл, честный файл ------------------------------

net="$(mktemp -d)"
printf 'настоящий файл' > "$net/source"
good_sum="$(sha256_of "$net/source")"
case "$(uname -s)" in MINGW*|MSYS*) source_url="file:///$(cygpath -m "$net/source")" ;; *) source_url="file://$net/source" ;; esac
FETCH_PAUSE=0

( fetch_checked "$source_url" "$net/fresh" "$good_sum" ) >/dev/null 2>&1
check 'файл с верной суммой скачивается' "$([ $? -eq 0 ] && cmp -s "$net/source" "$net/fresh" && printf 'да')"

( fetch_checked "file://$net/net-takogo" "$net/fresh" "$good_sum" ) >/dev/null 2>&1
check 'уже скачанный целиком файл сети не требует' "$([ $? -eq 0 ] && printf 'да')"

printf 'чужой и притом куда более длинный файл' > "$net/alien"
( fetch_checked "$source_url" "$net/alien" "$good_sum" ) >/dev/null 2>&1
check 'чужой кусок на месте файла — скачивается заново' "$([ $? -eq 0 ] && cmp -s "$net/source" "$net/alien" && printf 'да')"

( fetch_checked "$source_url" "$net/wrong" 'не та сумма' ) >/dev/null 2>&1
check 'подменённый файл не принимается и не остаётся' "$([ $? -ne 0 ] && [ ! -e "$net/wrong" ] && printf 'да')"

( fetch_checked "file://$net/net-takogo" "$net/none" "$good_sum" ) >/dev/null 2>&1
check 'не скачалось — отказ, а не успех' "$([ $? -ne 0 ] && printf 'да')"

( online() { return 1; }; die_step 'проба' ) >"$net/said" 2>&1
check 'без сети человек читает про интернет и что запустить снова' \
  "$(grep -q 'Пропал интернет' "$net/said" && grep -q 'ту же команду ещё раз' "$net/said" && printf 'да')"
( online() { return 0; }; die_step 'проба' ) >"$net/said" 2>&1
check 'сеть есть — про интернет не врём' "$(! grep -q 'Пропал интернет' "$net/said" && grep -q 'проба' "$net/said" && printf 'да')"
rm -rf "$net"
unset FETCH_PAUSE

# --- Node: своё из папки Джарвиса не теряется ----------------------------------

node_probe="$(mktemp -d)"
mkdir -p "$node_probe/new/bin" "$node_probe/new/lib/node_modules/npm" \
  "$node_probe/home/bin" "$node_probe/home/lib/node_modules/npm" "$node_probe/home/lib/node_modules/@openai/codex"
printf 'новый' > "$node_probe/new/bin/node"; printf 'новый' > "$node_probe/new/bin/npm"; printf 'новый' > "$node_probe/new/lib/node_modules/npm/v"
printf 'старый' > "$node_probe/home/bin/node"; printf 'codex' > "$node_probe/home/bin/codex"; printf 'старый' > "$node_probe/home/lib/node_modules/npm/old"
place_node "$node_probe/new" "$node_probe/home"
check 'Node и npm заменяются целиком' \
  "$([ "$(cat "$node_probe/home/bin/node")" = 'новый' ] && [ -f "$node_probe/home/lib/node_modules/npm/v" ] && [ ! -e "$node_probe/home/lib/node_modules/npm/old" ] && printf 'да')"
check 'поставленный раньше Codex при этом цел' \
  "$([ -f "$node_probe/home/bin/codex" ] && [ -d "$node_probe/home/lib/node_modules/@openai/codex" ] && printf 'да')"
rm -rf "$node_probe"

if have node && have npm; then
  check 'Node из будущего не годится, а нынешний — годится' \
    "$(! node_fits 999 && node_fits 22 && printf 'да')"
fi

# --- git: заглушка Apple — не git ----------------------------------------------

( command() { printf '/usr/bin/git\n'; }; xcode-select() { return 2; }; git() { return 0; }; git_ready )
check 'заглушка git без инструментов Apple не считается git' "$([ $? -ne 0 ] && printf 'да')"
( command() { printf '/usr/bin/git\n'; }; xcode-select() { return 0; }; git() { return 0; }; git_ready )
check 'git с инструментами Apple годится' "$([ $? -eq 0 ] && printf 'да')"
( command() { printf '/opt/homebrew/bin/git\n'; }; xcode-select() { return 2; }; git() { return 0; }; git_ready )
check 'git от Homebrew годится и без инструментов Apple' "$([ $? -eq 0 ] && printf 'да')"

check 'ставит в папку macOS, а не в домашнюю россыпь' \
  "$(grep -q 'Library/Application Support/Rujarvis' "$SCRIPT" && printf 'да')"

check 'ярлык — это .app, а не голый скрипт' \
  "$(grep -q 'Applications/Rujarvis.app' "$SCRIPT" && printf 'да')"

# Микрофон без этого ключа macOS не даст, а Джарвис без микрофона — картинка.
check 'в Info.plist есть объяснение про микрофон' \
  "$(grep -q 'NSMicrophoneUsageDescription' "$SCRIPT" && printf 'да')"

# Два замка Apple названы поимённо.
#
# Здесь держалась фраза «окна пока только на Windows» — и эта проверка
# держала её ЗА руку, пока драйвер мака уже сутки как работал. Проверка,
# сторожащая устаревшее обещание, хуже отсутствующей: она превращает правку
# документации в красный прогон.
#
# Без «Универсального доступа» CGEvent не падает, а молча ничего не делает —
# худший из отказов, и человек должен узнать о разрешении до первой команды,
# а не после десяти безответных.
check 'названы оба разрешения macOS, без которых окна молчат' \
  "$(grep -q 'Универсальный доступ' "$SCRIPT" && grep -q 'Запись экрана' "$SCRIPT" && printf 'да')"

# Apple Events — это весь драйвер рабочего стола на маке.
#
# Список окон, подъём, нажатия, ввод, чтение элементов и вождение Safari идут
# через osascript, а это Apple Events. Без объяснения в Info.plist macOS
# отказывает ТИХО: ни окна, ни ошибки, просто ничего не происходит. Это худший
# из отказов, и ловить его надо здесь, а не на живом маке тестера.
check 'в Info.plist объяснены Apple Events' \
  "$(grep -q 'NSAppleEventsUsageDescription' "$SCRIPT" && printf 'да')"

# Первый запуск должен быть очевидным.
#
# Человек только что поставил программу и ищет её глазами, а ~/Applications
# открывает не каждый день. Псевдоним Finder, а не symlink: symlink на .app
# Finder показывает файлом со сломанным значком.
check 'ярлык кладётся и на Рабочий стол' \
  "$(grep -q 'Desktop' "$SCRIPT" && grep -q 'alias file' "$SCRIPT" && printf 'да')"

# Повторная установка обязана довести до вершины ветки.
#
# Без этого человек остаётся на старом коде и не знает об этом: «переустановил,
# а баг на месте» — и чинить он будет не баг, а своё доверие.
check 'повторная установка доводит до вершины ветки' \
  "$(grep -q 'reset --hard' "$SCRIPT" && printf 'да')"

# Чужие правки не затираются молча.
#
# В папке сами появляются изменения: сборка, модели, случайно тронутый файл.
# Установщик не место для разбора чужих изменений, но потерять их нельзя —
# уходят в stash с датой в имени, и человеку говорят, как вернуть.
check 'чужие правки уходят в stash, а не под нож' \
  "$(grep -q 'stash push' "$SCRIPT" && grep -q 'stash pop' "$SCRIPT" && printf 'да')"

# Команда из README ставит ФАЙЛОМ, а не конвейером.
#
# Замер 26.09.2026: у скрипта, пришедшего по `curl | bash`, stdin уже пуст, и
# он не может ничего спросить — `read` возвращает неудачу сразу. Значит вопрос
# от corepack или pnpm молча провалится вместо того, чтобы дойти до
# человека. Файлом stdin остаётся терминалом, и это проверено тем же замером.
#
# Второй выигрыш — ключи. Через конвейер они достаются скрипту только после
# `-s --`, иначе их забирает себе bash; форму эту путали дважды. Файлом ключи
# пишутся обычным способом, и путать нечего.
#
# Раньше здесь сторожили именно `-s --`. Сторож, охраняющий форму, от которой
# отказались, превращает верную правку в красный прогон — поэтому правило
# теперь прямое: конвейера в командах установки быть не должно.
for readme in "$ROOT/README.md" "$ROOT/README.en.md"; do
  name=$(basename "$readme")
  piped=$(grep -nE 'install\.sh[^|]*\|[[:space:]]*bash' "$readme" || true)
  check "в $name установка идёт файлом, а не конвейером"     "$([ -z "$piped" ] && printf 'да')"
  [ -z "$piped" ] || printf '  %s
' "$piped"
  check "в $name есть скачивание установщика в файл"     "$(grep -q 'install.sh' "$readme" && grep -qE '\-o[[:space:]]+"?\$f' "$readme" && printf 'да')"
done

# --- кириллица в именах оболочки ---------------------------------------------
#
# В bash имя переменной — только латиница. `СКОЛЬКО=...` не присваивание, а
# команда, и оболочка отвечает 127. Поймано трижды за один день: дважды в
# прогоне на macOS и один раз в этих же проверках. Русские СТРОКИ в кавычках
# при этом живут прекрасно — ломаются именно имена.
#
# Ищем присваивания и подстановки с кириллицей в скриптах и в прогонах CI.
#
# Список читается ПО СТРОКАМ, а не делением по пробелам.
#
# `for file in $shell_files` разваливал путь вида «/Users/x/Мои проекты/…» на
# куски, каждый кусок отсеивался как несуществующий файл, и проверка печатала
# «ok», не посмотрев ни одного файла. Ровно тот провал, который она и должна
# ловить. Поэтому же ниже считается, сколько файлов реально просмотрено: ноль
# — это не успех.
shell_files=$(find "$ROOT/scripts" -name '*.sh' 2>/dev/null; find "$ROOT/.github/workflows" -name '*.yml' 2>/dev/null; echo "$ROOT/install.sh")
cyrillic_names=''
looked_at=0
while IFS= read -r file; do
  [ -n "$file" ] || continue
  [ -f "$file" ] || continue
  looked_at=$((looked_at + 1))
  # Строки-комментарии пропускаем: в них кириллица и должна быть.
  hits=$(grep -nE '(^|[^#[:alnum:]_])[А-Яа-яЁё][А-Яа-яЁё_0-9]*=' "$file" 2>/dev/null | grep -vE '^[0-9]+:[[:space:]]*#' || true)
  if [ -n "$hits" ]; then
    cyrillic_names="$cyrillic_names$(basename "$file"): $(echo "$hits" | head -2 | tr '
' ' ')
"
  fi
done <<EOF
$shell_files
EOF
check 'проверке кириллицы досталось что проверять'   "$([ "$looked_at" -gt 0 ] && printf 'да')"
check 'в оболочке нет имён кириллицей: bash отвечает на них 127'   "$([ -z "$cyrillic_names" ] && printf 'да')"
[ -z "$cyrillic_names" ] || printf '%s' "$cyrillic_names"

# --- удаление: uninstall.sh ---------------------------------------------------
UNINSTALL="$ROOT/uninstall.sh"
check 'uninstall.sh: синтаксис в порядке' "$(bash -n "$UNINSTALL" 2>/dev/null && printf 'да')"
# Копии гашения процессов обязаны совпадать слово в слово: скрипты запускаются
# поодиночке, и разъехавшаяся копия гасила бы при удалении не то, что при установке.
for fn in own_jarvis_pids kill_tree stop_running_jarvis; do
  a="$(awk "/^${fn}\\(\\) \\{/,/^\\}/" "$SCRIPT")"
  b="$(awk "/^${fn}\\(\\) \\{/,/^\\}/" "$UNINSTALL")"
  check "$fn в uninstall.sh — та же, что в install.sh" "$([ -n "$a" ] && [ "$a" = "$b" ] && printf 'да')"
done
# shellcheck source=/dev/null
. "$UNINSTALL"
set +e
probe="$(mktemp -d)"
mkdir -p "$probe/Rujarvis/data" "$probe/empty/Rujarvis" "$probe/Other/data"
check 'папка Rujarvis с данными — Джарвис' "$(is_jarvis_root "$probe/Rujarvis" && printf 'да')"
check 'пустая Rujarvis — не Джарвис: удалять не по чему судить' "$(is_jarvis_root "$probe/empty/Rujarvis" || printf 'да')"
check 'чужое имя с данными — не Джарвис' "$(is_jarvis_root "$probe/Other" || printf 'да')"
check 'несуществующая — не Джарвис' "$(is_jarvis_root "$probe/nope/Rujarvis" || printf 'да')"
rm -rf "$probe"

# --- работающий Джарвис: гасится свой, по пути, а не по имени -----------------
#
# Две копии безобидного sleep под именем Electron в разных «установках».
# Установщик обязан погасить только ту, что лежит по пути ЕГО установки, и не
# тронуть вторую с тем же именем. Только на маке: установщик маковский, а на
# Linux ps обрезает имя до пятнадцати знаков.
if [ "$(uname -s)" = "Darwin" ]; then
  own_dir="$(mktemp -d)"
  other_dir="$(mktemp -d)"
  started=""
  for root in "$own_dir" "$other_dir"; do
    bin_dir="$root/node_modules/electron/dist/Electron.app/Contents/MacOS"
    mkdir -p "$bin_dir"
    cp /bin/sleep "$bin_dir/Electron"
    "$bin_dir/Electron" 300 &
    started="$started $!"
  done
  other_pid="${started##* }"
  sleep 1
  check 'своя копия «Electron» найдена по пути'     "$([ -n "$(own_jarvis_pids "$own_dir")" ] && printf 'да')"
  stop_running_jarvis "$own_dir" >/dev/null 2>&1
  stopped=$?
  check 'stop_running_jarvis говорит, что Джарвис был запущен'     "$([ "$stopped" -eq 0 ] && printf 'да')"
  check 'своя копия погашена'     "$([ -z "$(own_jarvis_pids "$own_dir")" ] && printf 'да')"
  check 'чужая с тем же именем жива'     "$(kill -0 "$other_pid" 2>/dev/null && printf 'да')"
  stop_running_jarvis "$own_dir" >/dev/null 2>&1
  again=$?
  check 'не запущен — ответ «нет», и ничего не гасится'     "$([ "$again" -eq 1 ] && printf 'да')"
  # Гасим только свои pid, записанные при запуске.
  for pid in $started; do kill "$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
  rm -rf "$own_dir" "$other_dir"

  # --- сторож сети: прерывает только то, что встало без интернета -------------
  # shellcheck source=/dev/null
  . "$SCRIPT"
  set +e
  GUARD_PAUSE=1
  stuck() { ( sleep 60; true ); }
  fine() { ( sleep 5; true ); }
  online() { return 1; }
  began=$SECONDS
  guard stuck 2>/dev/null
  code=$?
  check 'сторож: без сети зависшая команда прервана' "$([ "$code" -ne 0 ] && [ $((SECONDS - began)) -lt 20 ] && printf 'да')"
  check 'сторож: помечено, что пропал интернет' "$([ "$NET_LOST" = "1" ] && printf 'да')"
  check 'сторож: от прерванной команды ничего не осталось' "$(pgrep -P $$ sleep >/dev/null || printf 'да')"
  # Так ведёт себя npm: сигнал остановки получил, а не уходит.
  NET_LOST=0
  stubborn() { ( trap '' TERM; sleep 60; true ); }
  began=$SECONDS
  guard stubborn 2>/dev/null
  code=$?
  check 'сторож: команда, глухая к остановке, снята' "$([ "$code" -ne 0 ] && [ $((SECONDS - began)) -lt 20 ] && [ "$NET_LOST" = "1" ] && printf 'да')"
  NET_LOST=0
  online() { return 0; }
  guard fine
  check 'сторож: с сетью долгая команда доходит до конца' "$([ "$?" -eq 0 ] && [ "$NET_LOST" = "0" ] && printf 'да')"
  guard false
  check 'сторож: обычная ошибка — не «пропал интернет»' "$([ "$?" -eq 1 ] && [ "$NET_LOST" = "0" ] && printf 'да')"
  # Сеть моргнула: две неудачи из трёх — ещё не обрыв.
  blink="$(mktemp)"
  online() { printf 'x' >> "$blink"; [ $(($(wc -c < "$blink") % 3)) -eq 0 ]; }
  guard fine
  check 'сторож: короткий сбой связи команду не рвёт' "$([ "$?" -eq 0 ] && [ "$NET_LOST" = "0" ] && printf 'да')"
  rm -f "$blink"
else
  printf '  пропуск: процессы установки проверяются на маке\n'
fi

if [ "$failures" -gt 0 ]; then
  printf 'Провалено проверок: %s\n' "$failures" >&2
  exit 1
fi
printf 'install.sh: проверки функций пройдены\n'
