import { describe, expect, it } from 'vitest';

import { сценарийВхода, сценарийТерминала, терминалДляВхода } from './loginTerminal';

/**
 * Вход в аккаунт — единственный шаг онбординга, который обойти нельзя.
 *
 * Живой прогон 26.09.2026 у владельца: вкладка «войти» открывала окно, и в нём
 * стояло «"\\"C:\\Users\\ariel\\.local\\bin\\claude.exe\\"" не является
 * внутренней или внешней командой». То есть первый обязательный шаг не работал
 * вовсе, а поймать это не могло ничто: команда собиралась внутри Электрона и
 * никем не проверялась.
 */
const ПАПКА = 'C:\\Users\\John Smith\\AppData\\Local\\Rujarvis\\data';

describe('терминалДляВхода на Windows', () => {
  const путь = 'C:\\Users\\ariel\\.local\\bin\\claude.exe';

  it('не ставит своих кавычек в командную строку', () => {
    const запуск = терминалДляВхода(путь, ['auth', 'login'], ПАПКА, 'win32');

    // Node сам экранирует кавычки внутри аргумента как `\\"`, а этого cmd не
    // понимает. Своя кавычка в командной строке = сломанный вход.
    for (const довод of запуск.args) {
      expect(довод, `кавычка в доводе: ${довод}`).not.toContain('"');
    }
  });

  it('запускает файл сценария, а не сам CLI', () => {
    const запуск = терминалДляВхода(путь, ['auth', 'login'], ПАПКА, 'win32');

    // Кавычки уходят ВНУТРЬ файла, где их больше никто не переэкранирует. Это
    // и есть развязка: снаружи чисто, внутри наши кавычки.
    expect(запуск.file).toBe('cmd.exe');
    expect(запуск.args).toEqual(['/c', 'start', '', `${ПАПКА}\\vhod.cmd`]);
    expect(запуск.сценарий?.файл).toBe(`${ПАПКА}\\vhod.cmd`);
  });

  it('имя файла сценария — латиницей', () => {
    // cmd читает имена файлов своей кодовой страницей и кириллическое имя
    // просто не находит. Замерено: на этом спотыкнулась первая версия живой
    // проверки — заглушка с русским именем не запускалась вовсе.
    const имя = терминалДляВхода(путь, [], ПАПКА, 'win32').сценарий?.файл ?? '';
    expect(имя.split('\\').pop()).toMatch(/^[a-z.]+$/u);
  });

  it('заголовок окна — пустая строка, а не пара кавычек', () => {
    // `'""'` Node превратил бы в `"\\"\\""`. Пустая строка становится `""`
    // сама — тот же приём проверен живьём в запуске программ голосом.
    expect(терминалДляВхода(путь, [], ПАПКА, 'win32').args[2]).toBe('');
  });
});

describe('сценарийВхода', () => {
  it('берёт путь и доводы в кавычки', () => {
    const текст = сценарийВхода('C:\\Users\\John Smith\\bin\\claude.exe', ['auth', 'login']);

    // Пробел в пути — это имя человека из двух слов, случай обычный. Кавычки
    // здесь наши: внутри файла между этой строкой и cmd больше нет ничьего
    // экранирования, и ломаться нечему.
    expect(текст).toContain('"C:\\Users\\John Smith\\bin\\claude.exe" "auth" "login"');
  });

  it('оставляет окно открытым', () => {
    // Без pause окно закрывается вместе с CLI, и отказ входа мелькнёт и
    // исчезнет — то самое «тишина вместо причины», от которого лечим весь день.
    expect(сценарийВхода('C:\\x\\claude.exe', ['auth', 'login'])).toMatch(/\bpause\b/u);
  });

  it('переключает кодовую страницу на UTF-8', () => {
    // Иначе русский текст самого CLI приедет в окно мусором.
    expect(сценарийВхода('C:\\x\\claude.exe', [])).toContain('chcp 65001');
  });

  it('строки разделены возвратом каретки: это файл для cmd', () => {
    expect(сценарийВхода('C:\\x\\claude.exe', [])).toContain(String.fromCharCode(13));
  });
});

describe('терминалДляВхода на macOS', () => {
  const путь = '/Users/tester/.local/bin/claude';

  it('открывает файл в Терминале: разрешения управлять им не нужно', () => {
    const запуск = терминалДляВхода(путь, ['auth', 'login'], '/tmp', 'darwin');
    expect(запуск.file).toBe('open');
    expect(запуск.args).toEqual(['-a', 'Terminal', '/tmp/vhod-claude.command']);
    expect(запуск.сценарий?.файл).toBe('/tmp/vhod-claude.command');
  });

  it('у каждого CLI свой файл: второй вход не переписывает первый', () => {
    const файл = (cli: string) => терминалДляВхода(cli, ['login'], '/tmp', 'darwin').сценарий?.файл;
    expect(файл('/n/bin/codex')).not.toBe(файл('/n/bin/claude'));
  });

  it('Codex из папки Джарвиса находит Node: PATH — от Джарвиса', () => {
    const запуск = терминалДляВхода('/J/node/bin/codex', ['login'], '/tmp', 'darwin', 'Codex', '/J/node/bin:/usr/bin');
    expect(запуск.сценарий?.текст).toContain(`export PATH='/J/node/bin:/usr/bin':"$PATH"`);
  });

  it('берёт части в одинарные кавычки, а свои удваивает по правилу оболочки', () => {
    // Апостроф в имени человека — не редкость, и он закрыл бы строку оболочки.
    const текст = сценарийТерминала("/Users/o'brien/bin/claude", ['auth', 'login']);
    expect(текст).toContain(`exec '/Users/o'\\''brien/bin/claude' 'auth' 'login'`);
  });
});

describe('терминалДляВхода на остальном', () => {
  it('на линуксе зовёт общий терминал', () => {
    const запуск = терминалДляВхода('/usr/bin/claude', ['auth', 'login'], '/tmp', 'linux');
    expect(запуск).toEqual({ file: 'x-terminal-emulator', args: ['-e', '/usr/bin/claude', 'auth', 'login'] });
  });
});

/**
 * Со слов владельца после живого теста на маке 27.09.2026: обе кнопки
 * «Войти» увели во вход Claude Code, «в странное место». Окно теперь
 * называет своего агента — и человеку, и тому, кто разбирает жалобу.
 */
describe('окно входа называет агента', () => {
  it('мак: заголовок окна и строка перед командой — свой агент у каждой кнопки', () => {
    const codex = сценарийТерминала('/opt/homebrew/bin/codex', ['login'], 'Codex');
    const claude = сценарийТерминала('/Users/t/.local/bin/claude', ['auth', 'login'], 'Claude Code');
    expect(codex).toContain("'Вход в Codex'");
    expect(codex).toContain("exec '/opt/homebrew/bin/codex' 'login'");
    expect(codex).not.toContain('claude');
    expect(claude).toContain("'Вход в Claude Code'");
    expect(claude).toContain("exec '/Users/t/.local/bin/claude' 'auth' 'login'");
  });

  it('Windows: заголовок и строка — латиницей, команда прежняя', () => {
    const путь = ['C:', 'Users', 't', 'AppData', 'Roaming', 'npm', 'codex.cmd'].join(String.fromCharCode(92));
    const текст = сценарийВхода(путь, ['login'], 'Codex');
    expect(текст).toContain('title Rujarvis - Codex');
    expect(текст).toContain(`"${путь}" "login"`);
    const подписи = текст.split(String.fromCharCode(13) + String.fromCharCode(10)).filter((с) => /^(title|echo ===)/u.test(с));
    expect(подписи).toHaveLength(2);
    for (const с of подписи) expect(с).toMatch(/^[\x20-\x7e]+$/u);
  });

  it('без имени агента — как прежде, без подписи', () => {
    expect(сценарийТерминала('/bin/x', ['login'])).not.toContain('echo');
    expect(сценарийВхода('C:/x.cmd', ['login'])).not.toContain('title');
  });
});
