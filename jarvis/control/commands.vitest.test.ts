import { describe, expect, it } from 'vitest';

import { endsDictation, parseDirectCommand, parseDirectCommandInPhrase } from './commands';

/** Короткая запись: что за действие получилось. */
function act(phrase: string): string | null {
  const command = parseDirectCommand(phrase);
  if (!command) return null;
  switch (command.kind) {
    case 'key':
      return `key:${command.keys}`;
    case 'scroll':
      return `scroll:${command.amount}`;
    case 'click':
      return `click:${command.button}${command.double ? ':2' : ''}`;
    case 'type':
      return `type:${command.text}`;
    default:
      // Остальные виды команд здесь не разбираются, но молча возвращать
      // `undefined` нельзя: тогда несовпадение выглядит как «ничего не
      // разобралось», хотя разобралось — просто в другое.
      return command.kind;
  }
}

describe('клавиши', () => {
  it.each([
    ['enter', 'key:enter'],
    ['ввод', 'key:enter'],
    ['нажми enter', 'key:enter'],
    ['escape', 'key:escape'],
    ['отмена', 'key:escape'],
    ['таб', 'key:tab'],
    ['пробел', 'key:space'],
    ['удали', 'key:backspace'],
    ['вниз', 'key:down'],
    ['вверх', 'key:up'],
    ['влево', 'key:left'],
    ['вправо', 'key:right'],
  ])('«%s» → %s', (phrase, expected) => {
    expect(act(phrase)).toBe(expected);
  });
});

describe('сочетания', () => {
  it.each([
    ['скопируй', 'key:ctrl+c'],
    ['копировать', 'key:ctrl+c'],
    ['вставь', 'key:ctrl+v'],
    ['вырежи', 'key:ctrl+x'],
    ['отмени действие', 'key:ctrl+z'],
    ['выдели всё', 'key:ctrl+a'],
    ['сохрани', 'key:ctrl+s'],
    ['новая вкладка', 'key:ctrl+t'],
    ['закрой вкладку', 'key:ctrl+w'],
    ['переключись', 'key:alt+tab'],
    ['обнови', 'key:f5'],
    ['закрой окно', 'key:alt+f4'],
    ['разверни', 'key:win+up'],
    ['сверни', 'key:win+down'],
  ])('«%s» → %s', (phrase, expected) => {
    expect(act(phrase)).toBe(expected);
  });
});

describe('сочетание вслух', () => {
  it.each([
    ['нажми alt tab', 'key:alt+tab'],
    ['контрол шифт т', 'key:ctrl+shift+t'],
    ['альт эф четыре', 'key:alt+f4'],
    ['нажми вин д', 'key:win+d'],
    ['контрол плюс шифт плюс эскейп', 'key:ctrl+shift+escape'],
    ['press control shift t', 'key:ctrl+shift+t'],
  ])('«%s» → %s', (phrase, expected) => {
    expect(act(phrase)).toBe(expected);
  });

  it('одна буква без модификатора — не сочетание, а кнопка по названию', () => {
    expect(act('нажми т')).toBe('clickNamed');
  });
});

describe('приложение Claude', () => {
  it.each([
    ['Напиши клоду: почини сборку, пожалуйста.', 'почини сборку, пожалуйста.'],
    ['Джарвис, скажи клауду проверь тесты', 'проверь тесты'],
    ['спроси клода, что с CI?', 'что с CI?'],
    ['Tell Claude to run the tests.', 'run the tests.'],
    ['ask cloud what failed', 'what failed'],
  ])('«%s» — текст Claude как сказан', (phrase, text) => {
    expect(parseDirectCommandInPhrase(phrase)).toEqual({ kind: 'claudeSend', text });
  });

  it('«напиши» без Claude — не ему', () => {
    expect(parseDirectCommand('напиши письмо маме')?.kind).not.toBe('claudeSend');
    expect(parseDirectCommand('напиши привет')?.kind).not.toBe('claudeSend');
  });

  it.each([
    ['клод код', { kind: 'claudeMode', mode: 'code' }],
    ['переключись на клод чат', { kind: 'claudeMode', mode: 'chat' }],
    ['switch to claude code', { kind: 'claudeMode', mode: 'code' }],
    ['кто ждёт ответа', { kind: 'claudeWaiting' }],
    ['какие сессии ждут', { kind: 'claudeWaiting' }],
    ['which sessions are waiting', { kind: 'claudeWaiting' }],
    ['открой сессию мерчант', { kind: 'claudeSession', name: 'мерчант' }],
    ['go to session merchant', { kind: 'claudeSession', name: 'merchant' }],
    ['новая сессия', { kind: 'claudeNew' }],
    ['создай новую сессию в проекте мерчант', { kind: 'claudeNew', project: 'мерчант' }],
    ['start a new session in merchant', { kind: 'claudeNew', project: 'merchant' }],
    ['прерви клода', { kind: 'claudeInterrupt' }],
    ['interrupt claude', { kind: 'claudeInterrupt' }],
  ])('«%s»', (phrase, expected) => {
    expect(parseDirectCommand(phrase)).toEqual(expected);
  });
});

describe('прокрутка', () => {
  it('крутит вниз и вверх', () => {
    expect(act('прокрути вниз')).toBe('scroll:-3');
    expect(act('прокрути вверх')).toBe('scroll:3');
  });

  it('понимает «ниже» и «выше»', () => {
    expect(act('ниже')).toBe('scroll:-3');
    expect(act('выше')).toBe('scroll:3');
  });

  it('в самый низ — это клавиша, а не колесо', () => {
    expect(act('в самый низ')).toBe('key:ctrl+end');
    expect(act('в самый верх')).toBe('key:ctrl+home');
  });
});

describe('мышь', () => {
  it.each([
    ['кликни', 'click:left'],
    ['клик', 'click:left'],
    ['правый клик', 'click:right'],
    ['двойной клик', 'click:left:2'],
  ])('«%s» → %s', (phrase, expected) => {
    expect(act(phrase)).toBe(expected);
  });
});

describe('звук и медиа', () => {
  it.each([
    ['громче', 'key:volumeup'],
    ['тише звук', 'key:volumedown'],
    ['выключи звук', 'key:volumemute'],
    ['пауза', 'key:playpause'],
    ['следующий трек', 'key:nexttrack'],
  ])('«%s» → %s', (phrase, expected) => {
    expect(act(phrase)).toBe(expected);
  });

  it('«…на компьютере» в конце не мешает команде', () => {
    // Живая запись 28.09.2026: без этого фраза доходила до закрытия программ,
    // и по слову «компьютере» находился запущенный codex-computer-use-swift.
    expect(act('Выключи звук на компьютере.')).toBe('key:volumemute');
    expect(act('сделай громче на ноутбуке')).toBe('key:volumeup');
    expect(act('mute sound on my computer')).toBe('key:volumemute');
    // Только с конца: в середине «на компьютере» — уже содержание.
    expect(parseDirectCommand('на компьютере выключи звук')).toBeNull();
  });
});

describe('диктовка', () => {
  it('печатает продиктованное', () => {
    expect(act('напечатай привет как дела')).toBe('type:привет как дела');
  });

  it('«напиши» больше не печатает, а отдаёт работу агенту', () => {
    // Живой случай: человек сказал «напиши скиллы для поиска ассетов и звуков
    // и положи в нужную папку», и Джарвис НАПЕЧАТАЛ эти слова в активное окно.
    // В журнале это выглядело как «перестал отвечать»: задача не заводилась.
    //
    // Защита была списком вещей, которые «пишут» (письмо, отчёт, код), — но он
    // перечисляет то, о чём успели подумать, а человек говорит о чём угодно.
    // Буквальный набор остался за «напечатай» и режимом диктовки.
    expect(act('напиши спасибо за встречу')).toBe(null);
    expect(act('напиши скиллы для поиска ассетов')).toBe(null);
  });

  it('но «напечатай» печатает по-прежнему', () => {
    expect(act('напечатай спасибо за встречу')).toBe('type:спасибо за встречу');
    expect(act('введи пароль от вайфая')).toBe('type:пароль от вайфая');
  });

  it('не печатает пустоту', () => {
    expect(act('напечатай')).toBe(null);
  });
});

describe('заполнители в середине фразы', () => {
  it('«что ты сейчас делаешь» открывает окно работы', () => {
    // Живой случай: человек сказал именно так, и окно не открылось — таблицы
    // сверяются точным совпадением, а «сейчас» стояло в середине.
    expect(parseDirectCommand('что ты сейчас делаешь')).toEqual({ kind: 'log', on: true });
    expect(parseDirectCommand('ну что ты там делаешь')).toEqual({ kind: 'log', on: true });
  });

  it('заполнители не превращают просьбу в команду', () => {
    // Очистка не должна открывать дорогу перехвату: «найди отчёт за март»
    // остаётся работой для агента и после неё.
    expect(act('найди сейчас отчёт за март')).toBe(null);
    expect(act('сохрани там таблицу в папку джарвис')).toBe(null);
  });
});

describe('что НЕ должно перехватываться', () => {
  it('не путает задачу с сочетанием клавиш', () => {
    // Иначе «найди отчёт за март» нажмёт Ctrl+F вместо того, чтобы искать.
    expect(act('найди отчёт за март')).toBe(null);
    expect(act('сохрани таблицу в папку джарвис')).toBe(null);
    expect(act('скопируй файл на флешку')).toBe(null);
  });

  it('длинное описание клика оставляет агенту', () => {
    // Название кнопки — это пара слов. Всё длиннее нужно смотреть глазами.
    expect(act('кликни туда где написано что доставка бесплатная')).toBe(null);
  });

  it('не трогает запуск программ — это делает свой слой', () => {
    expect(act('открой хром')).toBe(null);
  });

  it('отличает диктовку от заказа текста', () => {
    // Продиктованное попадает в окно буква в букву; заказанное сочиняет агент.
    expect(act('напиши письмо Ивану про встречу')).toBe(null);
    expect(act('напиши отчет за сентябрь')).toBe(null);
    expect(act('напиши код который считает сумму')).toBe(null);
  });

  it('молчит на обычной речи', () => {
    expect(act('расскажи что нового')).toBe(null);
    expect(act('')).toBe(null);
  });

  it('не срабатывает на «вниз» внутри длинной фразы', () => {
    expect(act('прокрути вниз до самого конца страницы и найди итог')).toBe(null);
  });
});

describe('распознавание бывает неточным', () => {
  it('прощает лишнюю вежливость и знаки', () => {
    expect(act('нажми, пожалуйста, enter')).toBe('key:enter');
    expect(act('Скопируй!')).toBe('key:ctrl+c');
  });

  it('не зависит от регистра', () => {
    expect(act('ВВЕРХ')).toBe('key:up');
  });
});

describe('переключение между окнами', () => {
  it('понимает, на что переключиться', () => {
    const command = parseDirectCommand('переключись на хром');
    expect(command).toEqual({ kind: 'focus', title: 'хром' });
  });

  it.each([
    'перейди в блендер',
    'покажи окно блендер',
    'вернись в блендер',
  ])('«%s» тоже переключение', (phrase) => {
    const command = parseDirectCommand(phrase);
    expect(command?.kind).toBe('focus');
    expect((command as { title: string }).title).toBe('блендер');
  });

  it('без цели остаётся обычным alt+tab', () => {
    expect(parseDirectCommand('переключись')).toEqual({ kind: 'key', keys: 'alt+tab' });
  });

  it('не путает переключение с запуском', () => {
    // «Переключись» показывает уже открытое окно и разбирается здесь;
    // «открой» запускает и уходит своему слою в мосте.
    expect(parseDirectCommand('переключись на хром')).toEqual({ kind: 'focus', title: 'хром' });
    expect(parseDirectCommand('открой хром')).toBe(null);
  });
});

describe('режим диктовки', () => {
  it('включается', () => {
    // «Диктую» отсюда ушло: человек попросил этим словом предупреждать о
    // длинной мысли, а не включать печать. Печать — на «печатай».
    expect(parseDirectCommand('режим диктовки')).toEqual({ kind: 'dictation', on: true });
    expect(parseDirectCommand('печатай')).toEqual({ kind: 'dictation', on: true });
  });

  it('выключается', () => {
    expect(parseDirectCommand('конец диктовки')).toEqual({ kind: 'dictation', on: false });
    expect(parseDirectCommand('стоп диктовка')).toEqual({ kind: 'dictation', on: false });
  });
});

describe('«диктую» и «печатай» — разные вещи', () => {
  it('«диктую» включает длинную мысль, а не печать', () => {
    // Человек просил именно этим словом предупреждать, что будет говорить с
    // паузами: «максимальный перерыв между словами становится 5 секунд».
    expect(parseDirectCommand('диктую')).toEqual({ kind: 'longSpeech' });
    expect(parseDirectCommand('буду говорить долго')).toEqual({ kind: 'longSpeech' });
  });

  it('«печатай» включает печать в окно', () => {
    expect(parseDirectCommand('печатай')).toEqual({ kind: 'dictation', on: true });
    expect(parseDirectCommand('пиши за мной')).toEqual({ kind: 'dictation', on: true });
    expect(parseDirectCommand('режим диктовки')).toEqual({ kind: 'dictation', on: true });
  });

  it('«печатай что-то» по-прежнему печатает это что-то', () => {
    // Односложная форма не должна съесть форму с текстом.
    expect(parseDirectCommand('печатай привет как дела')).toEqual({
      kind: 'type',
      text: 'привет как дела',
    });
  });
});

describe('выход из диктовки распознаётся отдельно', () => {
  it('знает фразы окончания', () => {
    expect(endsDictation('конец диктовки')).toBe(true);
    expect(endsDictation('стоп диктовка')).toBe(true);
    expect(endsDictation('хватит диктовать')).toBe(true);
  });

  it('не принимает за конец обычный текст', () => {
    expect(endsDictation('и на этом всё, спасибо за встречу')).toBe(false);
    expect(endsDictation('конец рабочего дня')).toBe(false);
  });
});

describe('клик по названию', () => {
  it('понимает, по чему кликнуть', () => {
    expect(parseDirectCommand('кликни по кнопке войти')).toEqual({
      kind: 'clickNamed',
      query: 'войти',
    });
  });

  it.each(['нажми на сохранить', 'щелкни по ссылке подробнее', 'клик вкладку файл'])(
    '«%s» — тоже клик по названию',
    (phrase) => {
      expect(parseDirectCommand(phrase)?.kind).toBe('clickNamed');
    },
  );

  it('без названия остаётся кликом на месте курсора', () => {
    expect(parseDirectCommand('кликни')).toEqual({ kind: 'click', button: 'left' });
  });
});

describe('сетка', () => {
  it('показывается и убирается', () => {
    expect(parseDirectCommand('сетка')).toEqual({ kind: 'grid', on: true });
    expect(parseDirectCommand('покажи сетку')).toEqual({ kind: 'grid', on: true });
    expect(parseDirectCommand('убери сетку')).toEqual({ kind: 'grid', on: false });
  });

  it('кликает по номеру клетки цифрами и словами', () => {
    expect(parseDirectCommand('клик 45')).toEqual({ kind: 'gridClick', cell: 45 });
    expect(parseDirectCommand('кликни сорок пять')).toEqual({ kind: 'gridClick', cell: 45 });
  });

  it('уточняет отдельной фразой — иначе на слух неоднозначно', () => {
    // «Клик сорок пять пять» складывается в пятьдесят, а не в «45, доля 5».
    expect(parseDirectCommand('точнее 5')).toEqual({ kind: 'gridRefine', sub: 5 });
    expect(parseDirectCommand('уточни три')).toEqual({ kind: 'gridRefine', sub: 3 });
  });

  it('не принимает за клетку номер вне сетки', () => {
    expect(parseDirectCommand('кликни 500')?.kind).toBe('clickNamed');
  });

  it('не мешает клику по названию', () => {
    expect(parseDirectCommand('кликни войти')?.kind).toBe('clickNamed');
  });
});

describe('повторение', () => {
  it('повторяет команду столько раз, сколько сказали', () => {
    // Прокручивать по одному щелчку голосом невыносимо.
    expect(parseDirectCommand('прокрути вниз три раза')).toEqual({
      kind: 'repeat',
      times: 3,
      command: { kind: 'scroll', amount: -3 },
    });
  });

  it('понимает цифры и слова', () => {
    expect(parseDirectCommand('вниз 5 раз')).toEqual({
      kind: 'repeat',
      times: 5,
      command: { kind: 'key', keys: 'down' },
    });
    expect(parseDirectCommand('удали два раза')).toEqual({
      kind: 'repeat',
      times: 2,
      command: { kind: 'key', keys: 'backspace' },
    });
  });

  it('не повторяет бесконечно', () => {
    // «Сто раз» по ошибке распознавания — это сто нажатий в чужом документе.
    //
    // Форма утверждается ЯВНО: прежнее `command?.kind === 'repeat' && …`
    // давало `false` при `null`, а `expect(false).toBeLessThanOrEqual(20)`
    // проходит — предел не проверялся вовсе.
    const command = parseDirectCommand('вниз сто раз');
    expect(command?.kind).toBe('repeat');
    const times = command?.kind === 'repeat' ? command.times : Number.POSITIVE_INFINITY;
    expect(times).toBeLessThanOrEqual(20);
  });

  it('без числа остаётся обычной командой', () => {
    expect(parseDirectCommand('прокрути вниз')).toEqual({ kind: 'scroll', amount: -3 });
  });

  it('не принимает за повтор диктовку с числом', () => {
    expect(parseDirectCommand('напечатай три раза')).toEqual({ kind: 'type', text: 'три раза' });
  });

  it('не повторяет то, что повторять нельзя', () => {
    // Диктовка, сетка и список — не те вещи, которые делают пять раз подряд.
    expect(parseDirectCommand('режим диктовки два раза')).toBe(null);
  });
});

describe('имя в начале фразы не мешает команде', () => {
  // Живой случай 20.09.2026: человек говорит «Джарвис, переключись на Riot
  // Client», окно бодрствования уже открыто, имя остаётся в тексте — и ни одна
  // прямая команда не совпадает. Всё уходит агенту: тридцать секунд вместо
  // трёхсот миллисекунд. В журнале это выглядело как «не работает ничего».
  it('«джарвис» перед командой отбрасывается', () => {
    expect(parseDirectCommand('джарвис переключись на риот клиент')).toEqual({
      kind: 'focus',
      title: 'риот клиент',
    });
  });

  it('с запятой и заглавными — то же самое', () => {
    expect(parseDirectCommand('Джарвис, следующая вкладка')).toEqual({
      kind: 'key',
      keys: 'ctrl+tab',
    });
  });

  it('имя внутри фразы не трогаем: это может быть содержание', () => {
    expect(parseDirectCommand('напечатай джарвис молодец')).toEqual({
      kind: 'type',
      text: 'джарвис молодец',
    });
  });

  it('одно имя без команды командой не становится', () => {
    expect(parseDirectCommand('джарвис')).toBeNull();
  });
});

describe('вкладки', () => {
  it('понимает разные способы сказать одно', () => {
    for (const phrase of ['следующая вкладка', 'переключи вкладку', 'переключись на следующую вкладку']) {
      expect(parseDirectCommand(phrase)).toEqual({ kind: 'key', keys: 'ctrl+tab' });
    }
  });

  it('предыдущая вкладка — отдельная клавиша', () => {
    expect(parseDirectCommand('предыдущая вкладка')).toEqual({
      kind: 'key',
      keys: 'ctrl+shift+tab',
    });
  });
});

describe('запуск программы остаётся своему слою', () => {
  // Здесь его намеренно нет. В мосте запуск уже сделан лучше: там псевдонимы
  // («хром» → Chrome) и поиск по меню «Пуск», так что находится и то, чего в
  // таблице никогда не будет. Перехватывать его тут значило бы потерять оба.
  it('таблица запуск не разбирает', () => {
    expect(parseDirectCommand('открой хром')).toBeNull();
    expect(parseDirectCommand('запусти блендер')).toBeNull();
  });

  // Но имя обязано слетать и здесь: дальше по мосту фраза попадёт в слой
  // запуска, и «джарвис открой стим» должно дойти туда как «открой стим».
  it('имя впереди не мешает фразе дойти до слоя запуска', () => {
    expect(parseDirectCommand('джарвис открой стим')).toBeNull();
  });

  it('но занятое другими командами остаётся за ними', () => {
    expect(parseDirectCommand('открой лог')?.kind).toBe('log');
    expect(parseDirectCommand('джарвис открой лог')?.kind).toBe('log');
  });
});

describe('вкладка с названием — это переход в программу', () => {
  // Живой случай 20.09.2026: «Переключи вкладку на Edge» ушло агенту, и он
  // 75 секунд писал на C# код подъёма окна. Одно мгновенное действие вместо
  // минуты — вся разница между управлением голосом и голосовым пультом.
  it('с названием — переключение окна', () => {
    expect(parseDirectCommand('переключи вкладку на Edge')).toEqual({
      kind: 'focus',
      title: 'edge',
    });
    expect(parseDirectCommand('джарвис переключи вкладку на хром')).toEqual({
      kind: 'focus',
      title: 'хром',
    });
  });

  // Граница: без названия это по-прежнему Ctrl+Tab внутри текущего окна.
  it('без названия — по-прежнему Ctrl+Tab', () => {
    expect(parseDirectCommand('переключи вкладку')).toEqual({ kind: 'key', keys: 'ctrl+tab' });
    expect(parseDirectCommand('следующая вкладка')).toEqual({ kind: 'key', keys: 'ctrl+tab' });
  });
});

describe('включение диктовки важнее диктуемого текста', () => {
  // Сквозная проверка поймала: «печатай за мной» печатало слова «за мной»
  // вместо включения режима, потому что разбор текста стоял первым.
  it.each(['печатай за мной', 'пиши за мной', 'записывай за мной', 'джарвис печатай за мной'])(
    '«%s» включает режим',
    (said) => {
      expect(parseDirectCommand(said)).toEqual({ kind: 'dictation', on: true });
    },
  );

  // Граница: с настоящим текстом «печатай» по-прежнему печатает.
  it('но «печатай привет» печатает', () => {
    expect(parseDirectCommand('печатай привет как дела')).toEqual({
      kind: 'type',
      text: 'привет как дела',
    });
  });
});

describe('сказанное целиком, как человек и говорит', () => {
  // Сквозная проверка всех 62 обещанных команд, 20.09.2026. Каждая из них
  // работает слово в слово — и разваливается от одного естественного слова
  // рядом. Человек не заучивает справочник: он говорит «сверни окно», а не
  // «сверни».
  //
  // Цена у промаха разная, и худшие здесь не те, где ничего не произошло.

  // «Сверни окно» доходило до слоя закрытия и ЗАКРЫВАЛО окно: свернуть просили,
  // а работу потеряли. Необратимое действие вместо обратимого — худшее, что
  // может сделать голосовой помощник.
  it.each([
    ['сверни окно', 'key:win+down'],
    ['сверни это окно', 'key:win+down'],
    ['разверни окно', 'key:win+up'],
    ['разверни это окно', 'key:win+up'],
    ['закрой это окно', 'key:alt+f4'],
  ])('«%s» → %s', (phrase, expected) => {
    expect(act(phrase)).toBe(expected);
  });

  // «Открой новую вкладку» уходило в слой запуска, и Джарвис искал в меню
  // «Пуск» программу с названием «новую вкладку».
  it.each([
    ['открой новую вкладку', 'key:ctrl+t'],
    ['закрой эту вкладку', 'key:ctrl+w'],
    ['вернись на предыдущую вкладку', 'key:ctrl+shift+tab'],
    ['вернись к предыдущей вкладке', 'key:ctrl+shift+tab'],
  ])('«%s» → %s', (phrase, expected) => {
    expect(act(phrase)).toBe(expected);
  });

  // «Кликни правой кнопкой» превращалось в поиск кнопки с названием «правой
  // кнопкой» — то есть в клик неизвестно куда или в уход к агенту.
  it.each([
    ['кликни правой кнопкой', 'click:right'],
    ['нажми правой кнопкой', 'click:right'],
    ['правой кнопкой мыши', 'click:right'],
    ['двойной щелчок', 'click:left:2'],
    ['щелкни дважды', 'click:left:2'],
  ])('«%s» → %s', (phrase, expected) => {
    expect(act(phrase)).toBe(expected);
  });

  // «Нажми стрелку вниз» искалось как кнопка с названием «стрелку вниз».
  it.each([
    ['нажми стрелку вниз', 'key:down'],
    ['стрелка вверх', 'key:up'],
    ['нажми стрелку влево', 'key:left'],
    ['стрелку вправо', 'key:right'],
  ])('«%s» → %s', (phrase, expected) => {
    expect(act(phrase)).toBe(expected);
  });

  it.each([
    ['прокрути страницу вниз', 'scroll:-3'],
    ['прокрути страницу вверх', 'scroll:3'],
    ['пролистай вниз', 'scroll:-3'],
    ['пролистай вверх', 'scroll:3'],
    ['страницу вниз', 'key:pagedown'],
    ['страницу вверх', 'key:pageup'],
  ])('«%s» → %s', (phrase, expected) => {
    expect(act(phrase)).toBe(expected);
  });

  it.each([
    ['обнови страницу', 'key:f5'],
    ['отмени последнее действие', 'key:ctrl+z'],
    ['скопируй это', 'key:ctrl+c'],
    ['вставь сюда', 'key:ctrl+v'],
  ])('«%s» → %s', (phrase, expected) => {
    expect(act(phrase)).toBe(expected);
  });

  // Вопросы о работе человек задаёт со словом «ты», а в таблице его не было.
  it('«чем ты занят» открывает окно работы', () => {
    expect(parseDirectCommand('чем ты занят')).toEqual({ kind: 'log', on: true });
    expect(parseDirectCommand('покажи что ты делаешь')).toEqual({ kind: 'log', on: true });
  });

  it('«на каком ты шаге» отвечает о плане', () => {
    expect(parseDirectCommand('на каком ты шаге')).toEqual({ kind: 'where' });
  });

  it('«что умеешь» показывает список', () => {
    expect(parseDirectCommand('что умеешь')).toEqual({ kind: 'help', on: true });
    expect(parseDirectCommand('какие есть команды')).toEqual({ kind: 'help', on: true });
  });

  it('«не показывай окна» уводит в фон', () => {
    expect(parseDirectCommand('не показывай окна')).toEqual({ kind: 'mode', show: false });
  });

  // Граница между слоями. «Поставь на паузу» — просьба отложить РАБОТУ, и
  // слова остановки разбираются раньше этой таблицы. Забрать её сюда значило
  // бы на просьбу подождать переключить музыку.
  it('«поставь на паузу» таблица не забирает', () => {
    expect(parseDirectCommand('поставь на паузу')).toBeNull();
  });
});

describe('«ещё раз» — то же самое ещё раз', () => {
  // «Прокрути вниз ещё раз» — самая частая фраза при чтении страницы, и она не
  // разбиралась вовсе: счётчик повторов требовал числа, а «ещё» числом не
  // является. Тридцать секунд через агента за один щелчок колеса.
  it.each([
    ['прокрути вниз еще раз', 'scroll:-3'],
    ['прокрути вниз ещё раз', 'scroll:-3'],
    ['вниз еще раз', 'key:down'],
    ['нажми enter еще раз', 'key:enter'],
    ['кликни еще раз', 'click:left'],
  ])('«%s» → %s', (phrase, expected) => {
    expect(act(phrase)).toBe(expected);
  });

  // Граница: продиктованный текст не теряет своих слов.
  it('в диктовке «ещё раз» остаётся текстом', () => {
    expect(parseDirectCommand('напечатай привет еще раз')).toEqual({
      kind: 'type',
      text: 'привет еще раз',
    });
  });

  // Граница: без команды впереди повторять нечего.
  it('одинокое «ещё раз» командой не становится', () => {
    expect(parseDirectCommand('еще раз')).toBeNull();
    expect(parseDirectCommand('открой блендер еще раз')).toBeNull();
  });
});

describe('обычные просьбы остаются работой для агента', () => {
  // Перехватить просьбу таблицей — значит сделать половину дела и отчитаться
  // целым. Каждая фраза здесь начинается со слова команды и командой не
  // является.
  it.each([
    'найди отчет за март',
    'сохрани отчет в папку загрузки',
    'удали этот файл завтра',
    'напиши письмо маме',
    'вставь картинку в презентацию',
    'обнови данные в таблице',
    'выдели все файлы в папке',
    'прокрути вниз и найди цену',
    'открой блендер и сделай ракету',
    'громче говори',
    'пауза на минуту',
    'кликни туда где написано что доставка бесплатная',
  ])('«%s» уходит агенту', (phrase) => {
    expect(parseDirectCommand(phrase)).toBeNull();
  });
});

describe('оверлей в игре', () => {
  it.each([
    'оверлей',
    'включи оверлей',
    'покажи оверлей',
    'подсказки',
    'включи подсказки',
  ])('«%s» включает картинку и голос', (phrase) => {
    expect(parseDirectCommand(phrase)).toEqual({ kind: 'dotaOverlay', mode: 'full' });
  });

  it.each([
    'только показывай',
    'только картинку',
    'только на экране',
    'подсказки на экран',
  ])('«%s» оставляет картинку без голоса', (phrase) => {
    expect(parseDirectCommand(phrase)).toEqual({ kind: 'dotaOverlay', mode: 'silent' });
  });

  it.each([
    'выключи оверлей',
    'убери оверлей',
    'закрой оверлей',
    'выключи подсказки',
    'убери подсказки',
  ])('«%s» убирает всё', (phrase) => {
    expect(parseDirectCommand(phrase)).toEqual({ kind: 'dotaOverlay', mode: 'off' });
  });

  it('фраза с довеском уходит агенту, а не включает оверлей', () => {
    // Общее правило дома: совпадение должно быть точным. «Подсказки по сборке
    // против Лича» — это вопрос, а не выключатель.
    expect(parseDirectCommand('подсказки по сборке против лича')).toBeNull();
  });
});

describe('аварийный выключатель', () => {
  it.each(['убейся', 'умри', 'сдохни', 'убей агента', 'убей все процессы'])(
    '«%s» убивает процессы агента',
    (phrase) => {
      expect(parseDirectCommand(phrase)).toEqual({ kind: 'selfDestruct' });
    },
  );

  it('фраза с довеском уходит агенту', () => {
    // «Убей процесс блокнота» — работа, а не аварийный выключатель.
    expect(parseDirectCommand('убей процесс блокнота')).toBeNull();
  });
});

/**
 * Настройки голосом.
 *
 * Настройки живут в окне, окно открывается мышью — а человек, ради которого
 * это делается, мышью может не владеть. Громкость, скорость и размер должны
 * меняться голосом и без единого клика.
 */
describe('настройки голосом', () => {
  it.each([
    ['говори громче', 'speechVolume', 'up'],
    ['говори тише', 'speechVolume', 'down'],
    ['говори медленнее', 'speechSpeed', 'down'],
    ['помедленнее', 'speechSpeed', 'down'],
    ['плохо вижу', 'bigMode', 'on'],
    ['крупнее', 'bigMode', 'on'],
    ['обычный шрифт', 'bigMode', 'off'],
    ['не отзывайся', 'wakeAck', 'off'],
    ['выключи микрофон', 'mic', 'off'],
    ['speak slower', 'speechSpeed', 'down'],
  ])('«%s» меняет %s в сторону %s', (фраза, what, direction) => {
    expect(parseDirectCommand(фраза)).toEqual({ kind: 'setting', what, direction });
  });

  /**
   * «Громче» — это системный звук, и отнимать его нельзя.
   *
   * Человек, сказавший «громче», имеет в виду музыку или видео, а не речь
   * Джарвиса. Поэтому у речи фразы длиннее и однозначнее.
   */
  it('«громче» осталось системной громкостью', () => {
    expect(parseDirectCommand('громче')).toEqual({ kind: 'key', keys: 'volumeup' });
    expect(parseDirectCommand('сделай тише')).toEqual({ kind: 'key', keys: 'volumedown' });
  });

  it('включить микрофон голосом нельзя — и такой команды нет', () => {
    // Выключенный микрофон не слышит просьбы включиться. Вместо команды —
    // возврат по времени, пять минут.
    expect(parseDirectCommand('включи микрофон')).not.toMatchObject({ kind: 'setting' });
  });
});

/**
 * Живой лог владельца 26–27.09.2026: команда последним предложением после
 * вступления и «закрой вкладку <браузер>» уходили в разговор и к агенту —
 * 28–94 с вместо секунды, одна кончилась «не получилось».
 */
describe('команда после вступления и вкладка названного браузера', () => {
  it('живые фразы из лога — прямые команды', () => {
    expect(parseDirectCommandInPhrase('Ну какой PDF dir? Закрой вкладку')).toEqual({ kind: 'key', keys: 'ctrl+w' });
    expect(parseDirectCommandInPhrase('Что еще умеем? Переключись на Edge')).toEqual({ kind: 'focus', title: 'edge' });
    expect(parseDirectCommandInPhrase('Ничего ты не закрыл Закрой последнюю вкладку в Edge')).toEqual({
      kind: 'key',
      keys: 'ctrl+w',
      browser: 'edge',
    });
    expect(parseDirectCommand('Закрой вкладку Brave')).toEqual({ kind: 'key', keys: 'ctrl+w', browser: 'brave' });
  });

  it('текущая и последняя вкладка — та, что открыта; на обоих языках', () => {
    expect(parseDirectCommand('закрой текущую вкладку')).toEqual({ kind: 'key', keys: 'ctrl+w' });
    expect(parseDirectCommand('закрой последнюю вкладку в браузере')).toEqual({ kind: 'key', keys: 'ctrl+w' });
    expect(parseDirectCommand('close the current tab in chrome')).toEqual({ kind: 'key', keys: 'ctrl+w', browser: 'chrome' });
    expect(parseDirectCommand('close the last tab')).toEqual({ kind: 'key', keys: 'ctrl+w' });
  });

  it('название вкладки — не браузер: такая фраза остаётся агенту', () => {
    // «Закрой вкладку PDFDIR» — это вкладка с таким названием, не текущая.
    expect(parseDirectCommandInPhrase('закрой вкладку PDFDIR')).toBeNull();
  });

  it('хвост — только с границы предложения и не короче двух слов', () => {
    // Иначе «Не нажимай Enter» нажало бы Enter.
    expect(parseDirectCommandInPhrase('Не нажимай Enter')).toBeNull();
    expect(parseDirectCommandInPhrase('я говорил закрой вкладку вчера')).toBeNull();
    expect(parseDirectCommandInPhrase('Что там? Копируй')).toBeNull();
  });
});

describe('вкладки из живого журнала 28.09.2026', () => {
  it('направление узнаётся и в искажённом слове — клавиша вкладок, а не поиск окна', () => {
    expect(parseDirectCommand('вернись на предбывающую вкладку')).toEqual({ kind: 'key', keys: 'ctrl+shift+tab' });
    expect(parseDirectCommand('переключительно предыдущую вкладку в браузере')).toEqual({ kind: 'key', keys: 'ctrl+shift+tab' });
    expect(parseDirectCommand('вернись на прошлую вкладку')).toEqual({ kind: 'key', keys: 'ctrl+shift+tab' });
    expect(parseDirectCommand('перейди на следущую вкладку')).toEqual({ kind: 'key', keys: 'ctrl+tab' });
  });

  it('«вернись на вкладку с X» — переход к X, без предлога', () => {
    expect(parseDirectCommand('Вернись на вкладку с имбар')).toEqual({ kind: 'focus', title: 'имбар' });
    expect(parseDirectCommand('переключись на вкладку со спотифай')).toEqual({ kind: 'focus', title: 'спотифай' });
    // Начало имени на «с» предлогом не считается.
    expect(parseDirectCommand('переключись на вкладку спотифай')).toEqual({ kind: 'focus', title: 'спотифай' });
  });

  it('просьба про вкладку внутри работы — не команда', () => {
    expect(parseDirectCommand('найди предыдущую вкладку с отчётом и сравни')).toBeNull();
  });
});

describe('мгновенное вместо агента (живой журнал 28.09.2026)', () => {
  it('громкость числом — на обоих языках, только число после «на/до»', () => {
    expect(parseDirectCommand('поставь громкость на 70')).toEqual({ kind: 'volume', level: 70 });
    expect(parseDirectCommand('Опусти звук до 30%')).toEqual({ kind: 'volume', level: 30 });
    expect(parseDirectCommand('громкость пятьдесят')).toEqual({ kind: 'volume', level: 50 });
    expect(parseDirectCommand('set volume to 40')).toEqual({ kind: 'volume', level: 40 });
    expect(parseDirectCommand('поставь громкость на 170')).toBeNull();
    expect(parseDirectCommand('звук на компьютере')).toBeNull();
  });

  it('«сделай звук потише» — клавиша громкости, а не разговор', () => {
    expect(act('сделай звук потише')).toBe('key:volumedown');
    expect(act('сделай погромче')).toBe('key:volumeup');
    expect(act('turn the volume down')).toBe('key:volumedown');
  });

  it('«сверни Edge» — свернуть названное; «сверни все окна» — рабочий стол', () => {
    expect(parseDirectCommand('сверни Edge')).toEqual({ kind: 'minimize', title: 'edge' });
    expect(parseDirectCommand('minimize Blender')).toEqual({ kind: 'minimize', title: 'blender' });
    expect(act('Сверни все окна.')).toBe('key:win+d');
    expect(act('minimize all windows')).toBe('key:win+d');
    expect(act('сверни окно')).toBe('key:win+down');
    expect(act('сверни')).toBe('key:win+down');
  });

  it('«открой сайт Netflix» — сайт, а не агент и не программа', () => {
    expect(parseDirectCommand('открой сайт Netflix')).toEqual({ kind: 'openSite', name: 'netflix' });
    expect(parseDirectCommand('открой мне сайт нетфликс')).toEqual({ kind: 'openSite', name: 'нетфликс' });
    expect(parseDirectCommand('перейди на сайт гитхаб')).toEqual({ kind: 'openSite', name: 'гитхаб' });
    expect(parseDirectCommand('open the website github')).toEqual({ kind: 'openSite', name: 'github' });
  });
});

describe('меню «Пуск» и поиск Windows (живой журнал 29.09.2026)', () => {
  it('«сверни меню пуск» — Escape, а не поиск окна «меню пуск»', () => {
    for (const phrase of ['Сверни меню пуск', 'закрой пуск', 'закрой поиск', 'убери меню пуск', 'close the start menu', 'close search']) {
      expect(act(phrase), phrase).toBe('key:escape');
    }
    // Обычное окно по названию — по-прежнему окно.
    expect(parseDirectCommand('сверни блендер')).toEqual({ kind: 'minimize', title: 'блендер' });
  });
});

describe('запись кнопкой окна (живой журнал 29.09.2026)', () => {
  it('«начни/останови запись» — кнопка активного окна, а не закрытие программы «запись»', () => {
    expect(parseDirectCommand('начни записывать')).toEqual({ kind: 'clickNamed', query: 'запись' });
    expect(parseDirectCommand('Останови запись')).toEqual({ kind: 'clickNamed', query: 'остановить' });
    expect(parseDirectCommand('start recording')).toEqual({ kind: 'clickNamed', query: 'record' });
    expect(parseDirectCommand('stop recording')).toEqual({ kind: 'clickNamed', query: 'stop' });
  });
});
describe('конспект лекции голосом', () => {
  it('начать — с предметом и без, на обоих языках', () => {
    expect(parseDirectCommand('Джарвис, конспектируй лекцию по матанализу')).toEqual({ kind: 'lecture', on: true, subject: 'матанализу' });
    expect(parseDirectCommand('конспектируй лекцию')).toEqual({ kind: 'lecture', on: true });
    expect(parseDirectCommand('законспектируй по физике')).toEqual({ kind: 'lecture', on: true, subject: 'физике' });
    expect(parseDirectCommand('начни конспект лекции по линейной алгебре')).toEqual({ kind: 'lecture', on: true, subject: 'линейной алгебре' });
    expect(parseDirectCommand('начни конспект')).toEqual({ kind: 'lecture', on: true });
    expect(parseDirectCommand('take lecture notes for physics')).toEqual({ kind: 'lecture', on: true, subject: 'physics' });
  });

  it('закончить', () => {
    for (const phrase of ['закончи конспект', 'Останови конспект', 'конец лекции', 'stop lecture notes', 'end the lecture']) {
      expect(parseDirectCommand(phrase), phrase).toEqual({ kind: 'lecture', on: false });
    }
  });
});

describe('урок с репетитором', () => {
  it.each([
    ['Джарвис, позанимаемся статистикой', 'статистикой'],
    ['давай позанимаемся по статистике', 'статистике'],
    ['Позанимайся. Статистика.', 'статистика'],
    ['познимаемся статистикой', 'статистикой'],
    ['давай займёмся английским', 'английским'],
    ['займемся ивритом', 'ивритом'],
    ["Let's study statistics", 'statistics'],
    ['Let’s practice English', 'english'],
    ['let us study statistics', 'statistics'],
  ])('%s', (phrase, subject) => {
    expect(parseDirectCommand(phrase)).toEqual({ kind: 'tutor', subject });
  });

  it.each(['позанимаемся', 'открой урок', 'позови репетитора', 'start a lesson'])('без предмета: %s', (phrase) => {
    expect(parseDirectCommand(phrase)).toEqual({ kind: 'tutor' });
  });

  it.each(['займёмся делом', "let's go", 'чем занимаешься'])('не урок: %s', (phrase) => {
    expect(parseDirectCommand(phrase)?.kind).not.toBe('tutor');
  });
});
