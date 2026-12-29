/**
 * Прямые команды — то, что делается мгновенно, минуя агента.
 *
 * Это и есть разница между «управлением компьютером через голос» и голосовым
 * пультом с задержкой. Задача, отданная агенту, идёт полминуты: он читает
 * запрос, думает, зовёт инструменты, отвечает. Для «прокрути вниз» или «нажми
 * Enter» это непригодно — к моменту ответа человек давно сделал бы сам.
 *
 * Здесь список того, что не требует размышления. Фраза сопоставляется с
 * таблицей и превращается в нажатие клавиш, движение колеса или клик. Всё
 * остальное уходит агенту, как и раньше.
 *
 * ## Правило, ради которого всё это безопасно
 *
 * **Совпадение должно быть точным.** «Найди» — это Ctrl+F, а «найди отчёт за
 * март» — работа для агента. Если в фразе есть хоть что-то сверх команды,
 * значит человек имел в виду не сочетание клавиш. Ошибка в эту сторону стоит
 * секунды ожидания; в обратную — нажатого невпопад Ctrl+F посреди работы.
 */

import { stripFiller, withoutPlace } from '../voice/filler';
import { WAKE_WORD_VARIANTS } from '../voice/wakeWord';
import { разобратьСсылку } from './browserCommands';
import { firstMatch, type Rule } from './grammar';
import { GRID_CELLS, parseSpokenNumber } from './grid';

export type DirectCommand =
  /** `browser` — названный браузер («закрой вкладку в Brave»): клавиша идёт в него, а не в верхний. */
  | { kind: 'key'; keys: string; browser?: string }
  | { kind: 'scroll'; amount: number }
  | { kind: 'click'; button: 'left' | 'right' | 'middle'; double?: boolean }
  | { kind: 'type'; text: string }
  | { kind: 'focus'; title: string }
  /** Свернуть названное окно — не переднее, а то, что назвали. */
  | { kind: 'minimize'; title: string }
  /** Громкость системы числом, 0–100. */
  | { kind: 'volume'; level: number }
  /** Открыть сайт в браузере по умолчанию: по имени, не по адресу. */
  | { kind: 'openSite'; name: string }
  /** Конспект лекции: начать (с предметом, если назван) или закончить. */
  | { kind: 'lecture'; on: boolean; subject?: string }
  /** Курс лекции: идёт — писать в него; кончилась — перенести последнюю туда. */
  | { kind: 'lectureCourse'; course: string }
  /** Конспект по самой свежей записи из «Загрузок». */
  | { kind: 'lectureFile' }
  /** Разобрать самый свежий учебный документ из «Загрузок» — конвейер документов. */
  | { kind: 'documentFile' }
  /** Окно учёбы: квизы, карточки, экзамен. */
  | { kind: 'study' }
  /** Урок с репетитором у доски — по предмету, если назван. */
  | { kind: 'tutor'; subject?: string }
  /** Приложение Claude: написать в открытую сессию и отправить. */
  | { kind: 'claudeSend'; text: string }
  /** Какие сессии Claude ждут ответа. */
  | { kind: 'claudeWaiting' }
  /** Открыть сессию Claude по названию. */
  | { kind: 'claudeSession'; name: string }
  /** Новая сессия Claude — в проекте, если назван. */
  | { kind: 'claudeNew'; project?: string }
  /** Прервать ответ Claude — кнопкой Stop в приложении. */
  | { kind: 'claudeInterrupt' }
  /** Раздел приложения Claude: Code или Chat. */
  | { kind: 'claudeMode'; mode: 'code' | 'chat' }
  | { kind: 'dictation'; on: boolean }
  | { kind: 'clickNamed'; query: string }
  /** N-я ссылка страницы в браузере; -1 — последняя. */
  | { kind: 'openLink'; index: number }
  | { kind: 'grid'; on: boolean }
  | { kind: 'gridClick'; cell: number }
  | { kind: 'gridRefine'; sub: number }
  | { kind: 'help'; on: boolean }
  | { kind: 'log'; on: boolean }
  | { kind: 'where' }
  | { kind: 'mode'; show: boolean }
  | { kind: 'dotaOverlay'; mode: 'full' | 'silent' | 'off' }
  | { kind: 'selfDestruct' }
  | { kind: 'forgetTalk' }
  | { kind: 'longSpeech' }
  | { kind: 'setting'; what: НастройкаГолосом; direction: 'up' | 'down' | 'on' | 'off' }
  | { kind: 'repeat'; times: number; command: RepeatableCommand };

/** Что настраивается голосом, коротким словом. */
export type НастройкаГолосом = 'speechVolume' | 'speechSpeed' | 'bigMode' | 'wakeAck' | 'mic';

/**
 * Настройки, которые меняются одним словом.
 *
 * Зачем они есть. Настройки живут в окне, окно открывается мышью, а человек,
 * ради которого это делается, мышью может не владеть. Всё, что ему нужно
 * поправить в первый час — громкость, скорость речи, размер плашки, —
 * должно меняться голосом и без единого клика.
 *
 * Почему не «громче». Это слово уже занято системной громкостью, и отнимать
 * его нельзя: человек имеет в виду звук вообще, а не речь Джарвиса. Поэтому
 * для речи фразы однозначные — «говори громче».
 *
 * Микрофон выключается голосом, а включается сам через пять минут: включить
 * его голосом нельзя по определению, выключенный микрофон не слышит.
 */
const НАСТРОЙКИ_ГОЛОСОМ: Record<string, { what: НастройкаГолосом; direction: 'up' | 'down' | 'on' | 'off' }> = {
  'говори громче': { what: 'speechVolume', direction: 'up' },
  'говори погромче': { what: 'speechVolume', direction: 'up' },
  'погромче говори': { what: 'speechVolume', direction: 'up' },
  'speak louder': { what: 'speechVolume', direction: 'up' },
  'louder please': { what: 'speechVolume', direction: 'up' },

  'говори тише': { what: 'speechVolume', direction: 'down' },
  'говори потише': { what: 'speechVolume', direction: 'down' },
  'потише говори': { what: 'speechVolume', direction: 'down' },
  'speak quieter': { what: 'speechVolume', direction: 'down' },
  'speak softer': { what: 'speechVolume', direction: 'down' },

  'говори быстрее': { what: 'speechSpeed', direction: 'up' },
  'быстрее говори': { what: 'speechSpeed', direction: 'up' },
  'speak faster': { what: 'speechSpeed', direction: 'up' },

  'говори медленнее': { what: 'speechSpeed', direction: 'down' },
  'помедленнее': { what: 'speechSpeed', direction: 'down' },
  'говори помедленнее': { what: 'speechSpeed', direction: 'down' },
  'speak slower': { what: 'speechSpeed', direction: 'down' },

  'крупнее': { what: 'bigMode', direction: 'on' },
  'сделай крупнее': { what: 'bigMode', direction: 'on' },
  'крупный шрифт': { what: 'bigMode', direction: 'on' },
  'плохо вижу': { what: 'bigMode', direction: 'on' },
  'bigger text': { what: 'bigMode', direction: 'on' },
  'large text': { what: 'bigMode', direction: 'on' },

  'мельче': { what: 'bigMode', direction: 'off' },
  'обычный шрифт': { what: 'bigMode', direction: 'off' },
  'smaller text': { what: 'bigMode', direction: 'off' },
  'normal text': { what: 'bigMode', direction: 'off' },

  'не отзывайся': { what: 'wakeAck', direction: 'off' },
  'не говори да': { what: 'wakeAck', direction: 'off' },
  'stop answering me': { what: 'wakeAck', direction: 'off' },

  'отзывайся': { what: 'wakeAck', direction: 'on' },
  'answer me': { what: 'wakeAck', direction: 'on' },

  'выключи микрофон': { what: 'mic', direction: 'off' },
  'не слушай': { what: 'mic', direction: 'off' },
  'не слушай меня': { what: 'mic', direction: 'off' },
  'microphone off': { what: 'mic', direction: 'off' },
  'stop listening': { what: 'mic', direction: 'off' },
};

/**
 * Что имеет смысл повторять.
 *
 * Прокрутка и нажатия — да: крутить по одному щелчку голосом невыносимо.
 * Диктовка, сетка и список команд — нет: это режимы, а не действия, и
 * «включить диктовку пять раз» не значит ничего.
 */
export type RepeatableCommand =
  | { kind: 'key'; keys: string }
  | { kind: 'scroll'; amount: number }
  | { kind: 'click'; button: 'left' | 'right' | 'middle'; double?: boolean };

/** Больше этого — почти наверняка ослышка, а не просьба. */
const MAX_REPEAT = 20;

/** Список команд: показать и убрать. */
const HELP_ON = [
  'что ты умеешь', 'помощь', 'какие команды', 'справка', 'что можно сказать',
  'что умеешь', 'какие есть команды',
  // Английские фразы живут в тех же таблицах: русский режим их тоже
  // понимает, а английскому не нужна вторая копия логики.
  'what can you do', 'help', 'show commands', 'which commands', 'what can i say',
];
const HELP_OFF = [
  'убери список', 'закрой список', 'спрячь список', 'убери помощь',
  'hide commands', 'close the list', 'hide the list', 'hide help',
];

/**
 * Окно с рассказом о работе: показать и убрать.
 *
 * «Что ты делаешь» разбирается здесь, а не уходит агенту, и это осознанно.
 * Спросить голосом и ждать полминуты, пока агент опишет сам себя, — худший
 * способ ответить на вопрос, ответ на который уже написан в окне.
 */
const LOG_ON = [
  'что ты делаешь', 'покажи лог', 'открой лог', 'покажи что делаешь',
  'покажи работу', 'чем занят', 'что происходит', 'чем занимаешься',
  'что делаешь', 'покажи окно', 'открой окно', 'покажи чем занят',
  // Спрашивают со словом «ты» — и без него почти не спрашивают. Убрать «ты»
  // из речи целиком нельзя: тогда «где ты» превратится в «где».
  'чем ты занят', 'чем ты занимаешься', 'покажи что ты делаешь',
  'what are you doing', 'show log', 'show the log', 'open log', 'open the log',
  'show events', 'what is happening', 'what s happening', 'show your work',
];
const LOG_OFF = [
  'закрой лог', 'убери лог', 'спрячь лог', 'закрой окно лога', 'убери окно',
  'закрой окно работы',
  'close log', 'close the log', 'hide log', 'hide the log', 'hide events',
];

/**
 * «Где ты» — на каком шаге плана.
 *
 * Отвечает одной строкой и мгновенно. Тот же вопрос, отданный агенту, стоил бы
 * полминуты и запуска целой задачи ради того, что уже записано в файле.
 */
const WHERE = [
  'где ты', 'на каком шаге', 'какой план', 'покажи план', 'сколько осталось',
  // «Ё» здесь мертва: разбор приводит её к «е» раньше сравнения, и запись с
  // «ё» не совпадёт никогда. «Далеко ещё» пролежало так и не работало.
  'далеко еще', 'на каком ты шаге',
  'where are you', 'which step', 'what step', 'show plan', 'show the plan',
  'how much is left', 'what is the plan',
];

/**
 * Режим работы: на виду или в фоне.
 *
 * «На виду» — блендер открыт, файлы показываются, человек видит каждый шаг.
 * «В фоне» — та же работа, но молча и не лезя на экран: человек занят своим и
 * не хочет, чтобы у него под руками открывались окна.
 */
const MODE_SHOW = [
  'показывай все', 'работай на виду', 'работай при мне',
  'открывай окна', 'на виду',
  'show everything', 'work visibly', 'work in front of me', 'open windows',
];
const MODE_QUIET = [
  'работай в фоне', 'работай тихо', 'в фоне', 'фоновый режим', 'не показывай',
  'не открывай окна', 'работай молча', 'не показывай окна',
  'work in the background', 'work in background', 'background mode', 'work silently',
  'don t show', 'dont show windows', 'don t open windows',
];

/**
 * Оверлей в игре: три состояния, а не два.
 *
 * Среднее — то, что понадобится в важной игре: смотреть можно, а в ухо не
 * лезь. Без него человек будет выключать помощника целиком там, где хотел
 * приглушить только голос.
 *
 * ## Чего здесь нет и не будет
 *
 * Слов «молчи», «тишина», «тихо», «без голоса». Они принадлежат заглушению —
 * `jarvis/voice/interrupts.ts`, — а оно разбирается **раньше** этой таблицы
 * (см. `handleUtterance`, шаг первый). Фраза, совпавшая с заглушением, до
 * оверлея просто не доедет, а хуже того — отнимет у человека красную линию
 * «стоп и тишина», которая и без нас хрупкая: замер 20.09.2026 показал, что
 * из 36 обёрнутых форм не доходили 24.
 *
 * «Без голоса» я чуть не взял сюда именно так. Сторож в
 * `jarvis/voice/redLines.vitest.test.ts` гоняет каждую фразу отсюда через
 * разбор заглушения и требует, чтобы та не совпала.
 */
const DOTA_FULL = [
  'оверлей', 'включи оверлей', 'покажи оверлей', 'подсказки', 'включи подсказки',
  'подсказки в игре', 'включи подсказки в игре',
  'overlay', 'show overlay', 'turn on overlay', 'hints', 'show hints', 'game hints',
];
const DOTA_SILENT = [
  'только показывай', 'только картинку', 'только на экране', 'подсказки на экран',
  'показывай но не подсказывай',
  'only show', 'screen only', 'hints on screen only', 'show but don t talk',
];
const DOTA_OFF = [
  'выключи оверлей', 'убери оверлей', 'закрой оверлей', 'спрячь оверлей',
  'выключи подсказки', 'убери подсказки', 'без подсказок',
  'hide overlay', 'turn off overlay', 'close overlay', 'hide hints', 'turn off hints',
];

/** Всё, что относится к оверлею, — одним списком для сторожа красных линий. */
export const DOTA_OVERLAY_PHRASES: readonly string[] = [
  ...DOTA_FULL, ...DOTA_SILENT, ...DOTA_OFF,
];

/**
 * Аварийный выключатель: убить всё, что Джарвис запустил.
 *
 * ## Чем это отличается от «стоп»
 *
 * «Стоп» — вежливая просьба, и задача её слышит. Но если агент завис, ушёл в
 * бесконечный круг или перестал читать свой вход, вежливая просьба не доходит.
 * Тогда нужен выключатель, который не спрашивает.
 *
 * Убивает только своих детей — тех, чьи pid Джарвис отметил при запуске. Голос
 * при этом остаётся: человеку нужно прибить агента, а не остаться без
 * управления. Соблазн написать `taskkill /F /IM node.exe` велик и снёс бы
 * MCP-серверы, чужие сборки и редактор заодно.
 */
const KILL_ALL = [
  'убейся', 'умри', 'сдохни', 'убей агента', 'убей все процессы',
  'аварийная остановка', 'руби всё', 'руби все',
  'emergency stop', 'kill everything', 'kill all processes', 'kill the agent', 'kill switch',
];

/** Для сторожа красных линий: аварийные слова тоже не должны красть заглушение. */
export const KILL_PHRASES: readonly string[] = KILL_ALL;

/**
 * Начать разговор заново.
 *
 * Нить разговора держит живая сессия, и обычно это благо: «а почему?» есть о
 * чём спросить. Но когда человек переходит к другому делу, старая нить тянет
 * за собой чужой замысел и чужие предположения.
 *
 * Проверяется здесь, среди прямых команд, а не внутри самого разговора:
 * просьба закрыть сессию не должна зависеть от той сессии, которую закрывают.
 */
const FORGET_TALK = [
  'забудь разговор', 'забудь наш разговор', 'забудь о чём говорили',
  'забудь о чем говорили', 'начнём разговор заново', 'начнем разговор заново',
  'новый разговор',
  'forget the conversation', 'forget our conversation', 'new conversation',
  'start a new conversation', 'start the conversation over',
];

/** Для сторожа красных линий. */
export const FORGET_TALK_PHRASES: readonly string[] = FORGET_TALK;

/** Сетка с номерами: показать и убрать. */
const GRID_ON = ['сетка', 'покажи сетку', 'включи сетку', 'номера', 'grid', 'show grid', 'show the grid', 'numbers'];
const GRID_OFF = [
  'убери сетку', 'спрячь сетку', 'выключи сетку', 'без сетки',
  'hide grid', 'hide the grid', 'close the grid', 'no grid',
];

/**
 * Уточнение — отдельной фразой, а не хвостом к клику.
 *
 * «Клик сорок пять пять» на слух складывается в пятьдесят: составные
 * числительные не дают отличить номер клетки от номера доли. Два шага
 * однозначны и в цифрах, и в словах.
 */
const REFINE_PREFIXES = ['точнее', 'уточни', 'внутри', 'подклетка', 'refine', 'inside', 'zoom'];

/**
 * Начала фраз «кликни по чему-то».
 *
 * Названное вслух ищется в дереве доступности окна — том же, которым
 * пользуются экранные читалки, — и клик идёт в центр найденного. Не нашли —
 * задача уходит агенту, который посмотрит на экран.
 */
const CLICK_PREFIXES = ['кликни', 'клик', 'нажми', 'щелкни', 'нажми на', 'click', 'press', 'tap'];

/** Слова между глаголом и названием: «кликни по кнопке Войти». */
const CLICK_GLUE = [
  'по', 'на', 'в', 'кнопке', 'кнопку', 'кнопка', 'ссылке', 'ссылку', 'пункт', 'пункте', 'вкладку', 'вкладке', 'поле',
  'on', 'the', 'button', 'link', 'tab', 'field', 'item',
];

/**
 * Начала фраз переключения между окнами.
 *
 * Отдельно от запуска: «открой хром» — запустить программу, «переключись на
 * хром» — показать уже открытое окно. Разница ощутимая, когда Chrome уже
 * работает и запускать второй незачем.
 */
const FOCUS_PREFIXES = [
  'переключись на', 'переключись в', 'перейди в', 'перейди на',
  'покажи окно', 'вернись в', 'вернись на', 'сделай активным',
  // С названием впереди — это переход в программу, а не Ctrl+Tab внутри неё.
  //
  // Живой случай: «переключи вкладку на Edge» ушло агенту, и он 75 секунд
  // писал на C# код подъёма окна вместо одного мгновенного действия. Голое
  // «переключи вкладку» без названия остаётся Ctrl+Tab и разбирается раньше.
  'переключи вкладку на', 'переключись на вкладку', 'переключи на',
  'открой вкладку с', 'переключи окно на',
  'switch to', 'go to', 'bring up', 'show window', 'focus on', 'switch window to',
];

/** Включение и выключение диктовки. */
/**
 * Печать в активное окно.
 *
 * «Диктую» отсюда убрано и отдано длинной мысли: человек попросил именно этим
 * словом предупреждать, что будет говорить долго. Печать осталась на фразах,
 * которые ни с чем не спутать.
 */
const DICTATION_ON = [
  'печатай', 'режим диктовки', 'включи диктовку', 'записывай за мной',
  'печатай за мной', 'пиши за мной',
  'start dictation', 'dictation mode', 'dictation on', 'type after me', 'type what i say',
];

/**
 * Длинная мысль: человек предупреждает, что будет говорить с паузами.
 *
 * Слушатель ждёт пять секунд между кусками вместо двух с половиной и не
 * отдаёт мысль на глаголе просьбы посреди фразы. Держится до конца одного
 * сообщения.
 */
const LONG_SPEECH = [
  'диктую', 'я диктую', 'слушай длинно', 'длинное сообщение', 'длинная мысль',
  'сейчас длинно', 'буду говорить долго',
  'long message', 'long thought', 'i will talk for a while', 'listen long',
];
const DICTATION_OFF = [
  'конец диктовки', 'стоп диктовка', 'хватит диктовать', 'выключи диктовку',
  'end dictation', 'stop dictation', 'dictation off',
];

/**
 * Конец диктовки распознаётся отдельно от остальных команд.
 *
 * Пока идёт диктовка, всё услышанное печатается буква в букву, и разбирать
 * это как команды нельзя — иначе продиктованное слово «вниз» прокрутит
 * страницу вместо того, чтобы попасть в текст. Единственное исключение —
 * фраза выхода, и потому она проверяется сама по себе.
 */
export function endsDictation(utterance: string): boolean {
  return DICTATION_OFF.includes(normalise(utterance));
}

/**
 * Слова вежливости и заполнители, которые ничего не меняют.
 *
 * Список пополнен после живого случая: человек сказал «что ты СЕЙЧАС делаешь»,
 * и окно не открылось. Слово «сейчас» в списке было, но убиралось только по
 * краям фразы — а здесь оно стояло в середине. С тех пор `normalise` выбрасывает
 * заполнители отовсюду, и записывать их в таблицы не нужно: строка с «сейчас»
 * или «пожалуйста» внутри не совпадёт никогда.
 */
/**
 * Заполнители — общие для всех слоёв.
 *
 * Список жил здесь, а прерывания и просьба замолчать имели свои. Замер
 * 20.09.2026: из 36 обёрнутых форм «стоп» и «тишины» не доходили 24, потому
 * что там ни «быстро», ни «а теперь» не знали. Теперь список один, в
 * `voice/filler.ts`, и добавка у слоя — его собственное дело.
 *
 * Своей добавки здесь нет: всё, что снималось раньше, вошло в общий список.
 */

/** Та же фраза без заполнителей где угодно, а не только по краям. */
function dropFiller(phrase: string): string {
  return stripFiller(phrase.split(' ')).join(' ');
}

/** Глаголы нажатия перед самой клавишей: «нажми enter» — это «enter». */
const PRESS_VERBS = ['нажми', 'нажмите', 'жми', 'нажать', 'press', 'hit'];

/**
 * Начала диктовки.
 *
 * «Напечатай», «введи», «печатай» однозначны: человек просит набрать текст.
 *
 * «Напиши» отсюда убрано, и это исправление живой беды. Человек сказал «напиши
 * скиллы для поиска ассетов и звуков и положи в нужную папку» — и Джарвис
 * НАПЕЧАТАЛ эти слова в активное окно вместо того, чтобы сделать работу. В
 * журнале это выглядит как «перестал отвечать»: задача не заводилась вовсе.
 *
 * Защита была: список вещей, которые «пишут» (письмо, отчёт, код). Но он
 * перечисляет то, о чём успели подумать, а человек говорит о чём угодно —
 * «напиши скиллы», «напиши правило», «напиши разбор». Белый список здесь
 * защищает не ту сторону: цена ошибки — текст, набранный в чужое окно, и это
 * та самая необратимость, которой в голосовом помощнике быть не должно.
 *
 * Буквальный набор по-прежнему доступен: «напечатай …» и режим диктовки.
 */
const DICTATION_PREFIXES = ['напечатай', 'введи', 'печатай', 'type'];

/**
 * После этих слов «напиши» означает работу, а не диктовку.
 *
 * Разница принципиальная: продиктованное попадает в окно буква в букву, а
 * заказанное — проходит через агента, который это сочиняет.
 */
const WRITTEN_THINGS = [
  'письмо', 'письма', 'документ', 'отчет', 'код', 'программу', 'скрипт',
  'статью', 'текст', 'сообщение', 'план', 'заметку', 'функцию', 'тест',
  'a', 'an', 'letter', 'email', 'document', 'report', 'code', 'script', 'article',
  'message', 'note', 'function', 'test', 'program',
];

const KEYS: Record<string, string> = {
  // Одиночные клавиши.
  'enter': 'enter', 'ввод': 'enter', 'ентер': 'enter', 'интер': 'enter',
  'escape': 'escape', 'эскейп': 'escape', 'отмена': 'escape', 'закрой это': 'escape',
  'таб': 'tab', 'tab': 'tab',
  'пробел': 'space',
  'удали': 'backspace', 'стереть': 'backspace', 'бекспейс': 'backspace',
  'делит': 'delete', 'delete': 'delete',
  'вниз': 'down', 'вверх': 'up', 'влево': 'left', 'вправо': 'right',
  // «Нажми стрелку вниз» — так и говорят, когда клавиша названа вслух. Без
  // этих строк фраза уходила искать кнопку с названием «стрелку вниз».
  'стрелка вниз': 'down', 'стрелку вниз': 'down',
  'стрелка вверх': 'up', 'стрелку вверх': 'up',
  'стрелка влево': 'left', 'стрелку влево': 'left',
  'стрелка вправо': 'right', 'стрелку вправо': 'right',
  'страница вниз': 'pagedown', 'страница вверх': 'pageup',
  'страницу вниз': 'pagedown', 'страницу вверх': 'pageup',
  'в самый низ': 'ctrl+end', 'в самый верх': 'ctrl+home',
  'в начало строки': 'home', 'в конец строки': 'end',

  // Правка текста.
  'скопируй': 'ctrl+c', 'копировать': 'ctrl+c', 'копируй': 'ctrl+c',
  'скопируй это': 'ctrl+c',
  'вставь': 'ctrl+v', 'вставить': 'ctrl+v',
  'вставь сюда': 'ctrl+v',
  'вырежи': 'ctrl+x', 'вырезать': 'ctrl+x',
  'отмени действие': 'ctrl+z', 'отмени последнее': 'ctrl+z', 'верни как было': 'ctrl+z',
  'отмени последнее действие': 'ctrl+z',
  'повтори действие': 'ctrl+y',
  'выдели все': 'ctrl+a', 'выделить все': 'ctrl+a',
  'сохрани': 'ctrl+s', 'сохранить': 'ctrl+s',
  'найди': 'ctrl+f', 'поиск': 'ctrl+f',
  'печать': 'ctrl+p',

  // Вкладки и окна.
  //
  // Здесь важно опередить слои запуска и закрытия, а не только агента.
  // «Открой новую вкладку» доходило до запуска, и Джарвис искал в меню «Пуск»
  // программу с названием «новую вкладку»; «закрой эту вкладку» — до закрытия
  // программ. Прямые команды разбираются раньше обоих, поэтому лечится здесь.
  'новая вкладка': 'ctrl+t',
  'открой новую вкладку': 'ctrl+t',
  'закрой вкладку': 'ctrl+w',
  'закрой эту вкладку': 'ctrl+w',
  'верни вкладку': 'ctrl+shift+t',
  'следующая вкладка': 'ctrl+tab',
  // Одно и то же люди просят по-разному, и каждая несовпавшая формулировка
  // стоит тридцати секунд через агента вместо трёхсот миллисекунд.
  'переключи вкладку': 'ctrl+tab',
  'переключись на следующую вкладку': 'ctrl+tab',
  'следующую вкладку': 'ctrl+tab',
  'дальше вкладка': 'ctrl+tab',
  'предыдущая вкладка': 'ctrl+shift+tab',
  'предыдущую вкладку': 'ctrl+shift+tab',
  'переключись на предыдущую вкладку': 'ctrl+shift+tab',
  // «Вернись на предыдущую вкладку» разбиралось как переход в ОКНО с таким
  // названием: «вернись на» — начало фразы переключения окон, а окна
  // «предыдущую вкладку» не существует. Точное совпадение идёт раньше.
  'вернись на предыдущую вкладку': 'ctrl+shift+tab',
  'вернись к предыдущей вкладке': 'ctrl+shift+tab',
  'переключись': 'alt+tab', 'переключи окно': 'alt+tab',
  'обнови': 'f5', 'обновить': 'f5', 'перезагрузи страницу': 'f5',
  'обнови страницу': 'f5',
  'закрой окно': 'alt+f4',
  'закрой это окно': 'alt+f4',
  // «Сверни окно» доходило до слоя закрытия и ЗАКРЫВАЛО окно: просили свернуть,
  // а теряли работу. Необратимое вместо обратимого — худший вид промаха, и
  // стоил он одного недостающего слова в таблице.
  'разверни': 'win+up', 'развернуть': 'win+up', 'на весь экран': 'f11',
  'разверни окно': 'win+up', 'разверни это окно': 'win+up',
  'сверни': 'win+down', 'свернуть': 'win+down',
  'сверни окно': 'win+down', 'сверни это окно': 'win+down',
  'сверни все': 'win+d', 'покажи рабочий стол': 'win+d',
  // Живая запись владельца 28.09.2026: «Сверни все окна» не узнавалось.
  'сверни все окна': 'win+d',

  // Звук и медиа.
  'громче': 'volumeup', 'сделай громче': 'volumeup',
  'тише звук': 'volumedown', 'сделай тише': 'volumedown',
  'выключи звук': 'volumemute', 'без звука': 'volumemute',
  // Живые запись и журнал 28.09.2026: «сделай потише», «сделай звук потише»,
  // «сделаем музыку погромче» не узнавались и уходили агенту на 48 с.
  'сделай потише': 'volumedown', 'сделай погромче': 'volumeup',
  'сделай звук потише': 'volumedown', 'сделай звук погромче': 'volumeup',
  'сделай звук тише': 'volumedown', 'сделай звук громче': 'volumeup',
  'сделай музыку потише': 'volumedown', 'сделай музыку погромче': 'volumeup',
  // «Поставь на паузу» сюда намеренно не добавлено. Слова остановки
  // разбираются раньше таблицы, и «пауза», «на паузу» там уже есть: это
  // просьба отложить РАБОТУ, а не нажать клавишу плеера. Забрать её сюда
  // значило бы на просьбу подождать переключить музыку.
  'пауза': 'playpause', 'играй': 'playpause', 'продолжи музыку': 'playpause',
  'следующий трек': 'nexttrack', 'предыдущий трек': 'prevtrack',

  // По-английски. «Pause», «stop», «mute» здесь нет нарочно: это слова
  // остановки и заглушения, и они разбираются раньше таблицы.
  'arrow down': 'down', 'arrow up': 'up', 'arrow left': 'left', 'arrow right': 'right',
  'down arrow': 'down', 'up arrow': 'up', 'left arrow': 'left', 'right arrow': 'right',
  'space': 'space', 'backspace': 'backspace', 'page down': 'pagedown', 'page up': 'pageup',
  'go to the bottom': 'ctrl+end', 'go to the top': 'ctrl+home',
  'copy': 'ctrl+c', 'copy that': 'ctrl+c', 'paste': 'ctrl+v', 'paste it': 'ctrl+v', 'cut': 'ctrl+x',
  'undo': 'ctrl+z', 'undo that': 'ctrl+z', 'redo': 'ctrl+y',
  'select all': 'ctrl+a', 'save': 'ctrl+s', 'save it': 'ctrl+s', 'find': 'ctrl+f', 'print': 'ctrl+p',
  'new tab': 'ctrl+t', 'open a new tab': 'ctrl+t', 'open new tab': 'ctrl+t',
  'close tab': 'ctrl+w', 'close this tab': 'ctrl+w', 'close the tab': 'ctrl+w',
  'reopen tab': 'ctrl+shift+t', 'next tab': 'ctrl+tab', 'previous tab': 'ctrl+shift+tab',
  'switch tab': 'ctrl+tab', 'switch window': 'alt+tab', 'switch windows': 'alt+tab',
  'refresh': 'f5', 'reload': 'f5', 'refresh the page': 'f5', 'reload the page': 'f5',
  'close window': 'alt+f4', 'close this window': 'alt+f4', 'close the window': 'alt+f4',
  'maximize': 'win+up', 'maximize window': 'win+up', 'maximize the window': 'win+up',
  'minimize': 'win+down', 'minimize window': 'win+down', 'minimize the window': 'win+down',
  'full screen': 'f11', 'fullscreen': 'f11', 'show desktop': 'win+d', 'minimize all': 'win+d',
  'louder': 'volumeup', 'volume up': 'volumeup', 'turn it up': 'volumeup',
  'volume down': 'volumedown', 'turn it down': 'volumedown', 'mute sound': 'volumemute',
  'turn the volume down': 'volumedown', 'turn the volume up': 'volumeup',
  'make it quieter': 'volumedown', 'make it louder': 'volumeup',
  'turn the music down': 'volumedown', 'turn the music up': 'volumeup',
  'minimize all windows': 'win+d',
  'play music': 'playpause', 'resume music': 'playpause', 'next track': 'nexttrack',
  'previous track': 'prevtrack', 'next song': 'nexttrack', 'previous song': 'prevtrack',
};

/**
 * Все сочетания, которые таблица клавиш отдаёт драйверу.
 *
 * Для сверки со словарями драйверов: «громче» и «следующий трек» жили в этой
 * таблице, а в словарях обоих драйверов их не было — до 27.09.2026 обе фразы
 * кончались «Неизвестная клавиша».
 */
export const KEY_COMBOS: readonly string[] = [...new Set(Object.values(KEYS))];

const SCROLLS: Record<string, number> = {
  'прокрути вниз': -3, 'промотай вниз': -3, 'ниже': -3, 'листай вниз': -3,
  'прокрути вверх': 3, 'промотай вверх': 3, 'выше': 3, 'листай вверх': 3,
  // «Прокрути страницу вниз» — то же самое, только названо полностью.
  'прокрути страницу вниз': -3, 'пролистай вниз': -3,
  'прокрути страницу вверх': 3, 'пролистай вверх': 3,
  'scroll down': -3, 'scroll up': 3, 'scroll the page down': -3, 'scroll the page up': 3,
  'lower': -3, 'higher': 3,
};

const CLICKS: Record<string, { button: 'left' | 'right' | 'middle'; double?: boolean }> = {
  'кликни': { button: 'left' },
  'клик': { button: 'left' },
  'щелкни': { button: 'left' },
  'правый клик': { button: 'right' },
  'правой кнопкой': { button: 'right' },
  // Названная целиком, фраза уходила искать кнопку с надписью «правой кнопкой»:
  // разбор клика по названию стоит ниже и подбирал всё, что осталось.
  'кликни правой кнопкой': { button: 'right' },
  'нажми правой кнопкой': { button: 'right' },
  'щелкни правой кнопкой': { button: 'right' },
  'правой кнопкой мыши': { button: 'right' },
  'двойной клик': { button: 'left', double: true },
  'кликни дважды': { button: 'left', double: true },
  'двойной щелчок': { button: 'left', double: true },
  'щелкни дважды': { button: 'left', double: true },
  'click': { button: 'left' },
  'left click': { button: 'left' },
  'right click': { button: 'right' },
  'double click': { button: 'left', double: true },
  'middle click': { button: 'middle' },
};

export function parseDirectCommand(utterance: string): DirectCommand | null {
  // «Напиши клоду …» — раньше нормализации: текст уходит Claude как сказан,
  // с заглавными и знаками, а не строчными словами без запятых.
  const клоду = readClaudeSend(utterance);
  if (клоду) return клоду;

  const exact = normalise(utterance);
  if (!exact) return null;

  // Сперва как сказано, потом без слов-вставок. Порядок важен: «стоп» и «назад»
  // должны находиться сразу, а очистка нужна только тем фразам, которые её
  // переживают без потери смысла.
  const безВставок = dropFiller(exact);
  const direct = readDirect(exact) ?? readDirect(безВставок);
  if (direct) return direct;
  // «Выключи звук на компьютере» — это «выключи звук»; см. `withoutPlace`.
  const безМеста = withoutPlace(безВставок.split(' ')).join(' ');
  return безМеста === безВставок ? null : readDirect(безМеста);
}

/**
 * Глаголы, с которых начинается команда. С заглавной посреди фразы —
 * распознаватель так отмечает начало нового предложения и без точки.
 */
const ГЛАГОЛЫ_КОМАНД = new Set([
  'закрой', 'открой', 'переключи', 'переключись', 'перейди', 'вернись', 'нажми', 'кликни', 'щелкни',
  'прокрути', 'листай', 'сверни', 'разверни', 'покажи', 'убери', 'скопируй', 'вставь', 'выдели', 'обнови',
  'close', 'open', 'switch', 'go', 'press', 'click', 'scroll', 'minimize', 'maximize', 'show', 'copy',
  'paste', 'refresh', 'reload',
]);

/**
 * Прямая команда — и тогда, когда она последним предложением после
 * вступления.
 *
 * Живой лог владельца 26–27.09.2026: «Ну какой PDF dir? Закрой вкладку»,
 * «Что ещё умеем? Переключись на Edge», «Ничего ты не закрыл Закрой
 * последнюю вкладку в Edge» — команда целиком, но после вступления, и разбор
 * всей фразы её не видел. Фразы уходили в разговор и к агенту: 28–94 с
 * вместо секунды, одна кончилась «не получилось».
 *
 * Хвост берётся только с границы предложения: после «.?!…» или с заглавного
 * глагола-команды. И не короче двух слов: «Не нажимай Enter» не должно
 * превратиться в «Enter».
 */
export function parseDirectCommandInPhrase(utterance: string): DirectCommand | null {
  const целиком = parseDirectCommand(utterance);
  if (целиком) return целиком;
  const слова = utterance.trim().split(/\s+/u);
  for (let i = 1; i <= слова.length - 2; i += 1) {
    const послеТочки = /[.?!…]$/u.test(слова[i - 1] ?? '');
    const слово = слова[i] ?? '';
    const глагол = /^\p{Lu}/u.test(слово) && ГЛАГОЛЫ_КОМАНД.has(слово.replace(/[^\p{L}]/gu, '').toLowerCase());
    if (!послеТочки && !глагол) continue;
    const хвост = parseDirectCommand(слова.slice(i).join(' '));
    if (хвост) return хвост;
  }
  return null;
}

/**
 * Браузеры, как их называют: ключ — то, по чему узнаётся окно
 * (`окноБраузера`), слова — как их слышит распознаватель на обоих языках.
 */
export const БРАУЗЕРЫ_ПО_СЛОВАМ: Readonly<Record<string, readonly string[]>> = {
  edge: ['edge', 'эдж', 'эдже', 'едж', 'едже'],
  chrome: ['chrome', 'хром', 'хроме', 'хрома'],
  brave: ['brave', 'брейв', 'брейве', 'брэйв'],
  firefox: ['firefox', 'фаерфокс', 'фаерфоксе', 'файрфокс'],
  opera: ['opera', 'опера', 'опере'],
  yandex: ['yandex', 'яндекс', 'яндексе'],
  safari: ['safari', 'сафари'],
};

/**
 * Грамматика поверх таблицы: форма просьбы вместо точной строки.
 *
 * Стоит ПЕРЕД таблицами и покрывает те семейства, которые ломались чаще
 * всего: окна, вкладки, прокрутка. Слова сверяются по основе, поэтому
 * «сверни», «свернуть» и «сворачивай» совпадают сами.
 *
 * Порядок значим: частное раньше общего. «Переключи вкладку на хром» должно
 * попасть в переход к программе, а не в Ctrl+Tab.
 */
const ПРАВИЛА: Array<Rule<DirectCommand>> = [
  // КОНСПЕКТ ЛЕКЦИИ (решение владельца 29.09.2026) — раньше «запись» и «сайт».
  // Необязательные слова грамматика сначала пропускает, и «лекцию по» ушло бы
  // в название предмета: полные формы стоят раньше коротких.
  { pattern: '(конспектируй|законспектируй) (лекцию|лекции) по {предмет}', make: (s) => ({ kind: 'lecture', on: true, subject: s.предмет as string }) },
  { pattern: '(конспектируй|законспектируй) по {предмет}', make: (s) => ({ kind: 'lecture', on: true, subject: s.предмет as string }) },
  { pattern: '(конспектируй|законспектируй) [лекцию]', make: () => ({ kind: 'lecture', on: true }) },
  { pattern: '(начни|включи) (конспект|конспектировать) (лекцию|лекции) по {предмет}', make: (s) => ({ kind: 'lecture', on: true, subject: s.предмет as string }) },
  { pattern: '(начни|включи) (конспект|конспектировать) по {предмет}', make: (s) => ({ kind: 'lecture', on: true, subject: s.предмет as string }) },
  { pattern: '(начни|включи) (конспект|конспектировать) [лекцию] [лекции]', make: () => ({ kind: 'lecture', on: true }) },
  { pattern: '(закончи|останови|заверши|выключи|прекрати) (конспект|конспектировать) [лекции]', make: () => ({ kind: 'lecture', on: false }) },
  { pattern: '(конец|окончание) лекции', make: () => ({ kind: 'lecture', on: false }) },
  { pattern: '(take|start) [the] lecture notes (on|for|in) {where}', make: (s) => ({ kind: 'lecture', on: true, subject: s.where as string }) },
  { pattern: '(take|start) [the] lecture notes', make: () => ({ kind: 'lecture', on: true }) },
  { pattern: '(stop|end|finish) [the] lecture notes', make: () => ({ kind: 'lecture', on: false }) },
  { pattern: '(end|finish) [the] lecture', make: () => ({ kind: 'lecture', on: false }) },
  // Курс и файл — явными словами «конспект»/«лекция»: «это не то, это
  // другое» в разговоре не должно переносить лекции.
  // Слово «курс» — отдельной формой и раньше: необязательное слово грамматика
  // сначала пропускает, и оно ушло бы в название.
  { pattern: '(перенеси|переложи) (конспект|лекцию) в курс {курс}', make: (s) => ({ kind: 'lectureCourse', course: s.курс as string }) },
  { pattern: '(перенеси|переложи) (конспект|лекцию) в {курс}', make: (s) => ({ kind: 'lectureCourse', course: s.курс as string }) },
  { pattern: '(пиши|запиши|записывай) (конспект|лекцию) в курс {курс}', make: (s) => ({ kind: 'lectureCourse', course: s.курс as string }) },
  { pattern: '(пиши|запиши|записывай) (конспект|лекцию) в {курс}', make: (s) => ({ kind: 'lectureCourse', course: s.курс as string }) },
  { pattern: 'move [the] (notes|lecture) to the course {course}', make: (s) => ({ kind: 'lectureCourse', course: s.course as string }) },
  { pattern: 'move [the] (notes|lecture) to [the] {course}', make: (s) => ({ kind: 'lectureCourse', course: s.course as string }) },
  { pattern: 'file [the] (notes|lecture) under {course}', make: (s) => ({ kind: 'lectureCourse', course: s.course as string }) },
  { pattern: '[сделай] конспект (по|из) (последней|свежей|последнего|свежего) (записи|файла)', make: () => ({ kind: 'lectureFile' }) },
  { pattern: '[take] [lecture] notes from [the] (last|latest) (recording|file)', make: () => ({ kind: 'lectureFile' }) },
  // РАЗБОР ДОКУМЕНТА (конвейер, 20.10.2026): задание, силлабус, статья,
  // слайды — самый свежий из «Загрузок». Глагол свой, «разбери»: «конспект по
  // последнему файлу» остаётся за записью лекции.
  { pattern: '(разбери|разбирай) (последний|свежий|новый) (документ|файл)', make: () => ({ kind: 'documentFile' }) },
  { pattern: '(разбери|разбирай) документ', make: () => ({ kind: 'documentFile' }) },
  { pattern: 'go through [the] (last|latest|new) (document|file)', make: () => ({ kind: 'documentFile' }) },
  { pattern: 'break down [the] (last|latest|new) (document|file)', make: () => ({ kind: 'documentFile' }) },
  // ОКНО УЧЁБЫ.
  // Многословных вариантов в скобках грамматика не знает — каждый своей строкой.
  { pattern: '(открой|покажи) (учёбу|учебу)', make: () => ({ kind: 'study' }) },
  { pattern: '(открой|покажи) окно (учёбы|учебы)', make: () => ({ kind: 'study' }) },
  { pattern: '(учёба|учеба)', make: () => ({ kind: 'study' }) },
  { pattern: '(open|show) [the] study [window]', make: () => ({ kind: 'study' }) },
  // УРОК С РЕПЕТИТОРОМ. Формы с «по» — раньше: иначе «по» ушло бы в предмет.
  // «Позанимайся» и «познимаемся» — так «позанимаемся» слышит Whisper.
  { pattern: '[давай] (позанимаемся|позанимайся|познимаемся|займемся|займёмся) по {предмет}', make: (s) => ({ kind: 'tutor', subject: s.предмет as string }) },
  { pattern: '[давай] (позанимаемся|позанимайся|познимаемся) {предмет}', make: (s) => ({ kind: 'tutor', subject: s.предмет as string }) },
  { pattern: '[давай] (займемся|займёмся) английским', make: () => ({ kind: 'tutor', subject: 'английским' }) },
  { pattern: '[давай] (займемся|займёмся) ивритом', make: () => ({ kind: 'tutor', subject: 'ивритом' }) },
  { pattern: '[давай] позанимаемся', make: () => ({ kind: 'tutor' }) },
  { pattern: '(начни|начнем|начнём|открой) урок по {предмет}', make: (s) => ({ kind: 'tutor', subject: s.предмет as string }) },
  { pattern: '(начни|начнем|начнём|открой) урок', make: () => ({ kind: 'tutor' }) },
  { pattern: '(позови|открой|включи) репетитора', make: () => ({ kind: 'tutor' }) },
  { pattern: 'репетитор', make: () => ({ kind: 'tutor' }) },
  { pattern: '(потренируем|попрактикуем) {предмет}', make: (s) => ({ kind: 'tutor', subject: s.предмет as string }) },
  { pattern: 'lets (study|practice|practise) {subject}', make: (s) => ({ kind: 'tutor', subject: s.subject as string }) },
  { pattern: 'let s (study|practice|practise) {subject}', make: (s) => ({ kind: 'tutor', subject: s.subject as string }) },
  { pattern: 'let us (study|practice|practise) {subject}', make: (s) => ({ kind: 'tutor', subject: s.subject as string }) },
  { pattern: '(study|practice|practise) {subject} with me', make: (s) => ({ kind: 'tutor', subject: s.subject as string }) },
  { pattern: '(start|open) [a] lesson on {subject}', make: (s) => ({ kind: 'tutor', subject: s.subject as string }) },
  { pattern: '(start|open) [a] lesson', make: () => ({ kind: 'tutor' }) },
  { pattern: '[open] [the] tutor', make: () => ({ kind: 'tutor' }) },

  // ПРИЛОЖЕНИЕ CLAUDE (просьба владельца 30.09.2026: «напрямую контактировать с
  // Claude Code голосом полностью»). «Прерви», а не «останови»: «останови» и
  // «стоп» — слова остановки самого Джарвиса, их занимать нельзя.
  { pattern: '(открой|включи|покажи) (клод|клауд|клад) код', make: () => ({ kind: 'claudeMode', mode: 'code' }) },
  { pattern: '(переключись|перейди) (на|в) (клод|клауд|клад) код', make: () => ({ kind: 'claudeMode', mode: 'code' }) },
  { pattern: '(клод|клауд|клад) код', make: () => ({ kind: 'claudeMode', mode: 'code' }) },
  { pattern: '(открой|включи|покажи) (клод|клауд|клад) чат', make: () => ({ kind: 'claudeMode', mode: 'chat' }) },
  { pattern: '(переключись|перейди) (на|в) (клод|клауд|клад) чат', make: () => ({ kind: 'claudeMode', mode: 'chat' }) },
  { pattern: '(клод|клауд|клад) чат', make: () => ({ kind: 'claudeMode', mode: 'chat' }) },
  { pattern: '[open] (claude|cloud) code', make: () => ({ kind: 'claudeMode', mode: 'code' }) },
  { pattern: 'switch to (claude|cloud) code', make: () => ({ kind: 'claudeMode', mode: 'code' }) },
  { pattern: '[open] (claude|cloud) chat', make: () => ({ kind: 'claudeMode', mode: 'chat' }) },
  { pattern: 'switch to (claude|cloud) chat', make: () => ({ kind: 'claudeMode', mode: 'chat' }) },
  { pattern: 'какие сессии (ждут|ждет|ждёт) [ответа]', make: () => ({ kind: 'claudeWaiting' }) },
  { pattern: 'кто (ждет|ждёт) [ответа]', make: () => ({ kind: 'claudeWaiting' }) },
  { pattern: 'что (ждет|ждёт) в (клоде|клауде|кладе)', make: () => ({ kind: 'claudeWaiting' }) },
  { pattern: 'which sessions are waiting', make: () => ({ kind: 'claudeWaiting' }) },
  { pattern: 'who is waiting [for] [an] [answer]', make: () => ({ kind: 'claudeWaiting' }) },
  { pattern: '(открой|покажи) сессию {имя}', make: (s) => ({ kind: 'claudeSession', name: s.имя as string }) },
  { pattern: '(перейди|переключись) (в|на) сессию {имя}', make: (s) => ({ kind: 'claudeSession', name: s.имя as string }) },
  { pattern: '(open|show) [the] session {name}', make: (s) => ({ kind: 'claudeSession', name: s.name as string }) },
  { pattern: '(go|switch) to [the] session {name}', make: (s) => ({ kind: 'claudeSession', name: s.name as string }) },
  { pattern: '[создай|открой|начни] (новая|новую) сессия в проекте {проект}', make: (s) => ({ kind: 'claudeNew', project: s.проект as string }) },
  { pattern: '[создай|открой|начни] (новая|новую) сессию в проекте {проект}', make: (s) => ({ kind: 'claudeNew', project: s.проект as string }) },
  { pattern: '[создай|открой|начни] (новая|новую) сессия в {проект}', make: (s) => ({ kind: 'claudeNew', project: s.проект as string }) },
  { pattern: '[создай|открой|начни] (новая|новую) сессию в {проект}', make: (s) => ({ kind: 'claudeNew', project: s.проект as string }) },
  { pattern: '[создай|открой|начни] (новая|новую) (сессия|сессию)', make: () => ({ kind: 'claudeNew' }) },
  { pattern: '[start|open|create] [a] new session in [the] project {project}', make: (s) => ({ kind: 'claudeNew', project: s.project as string }) },
  { pattern: '[start|open|create] [a] new session in [the] {project}', make: (s) => ({ kind: 'claudeNew', project: s.project as string }) },
  { pattern: '[start|open|create] [a] new session', make: () => ({ kind: 'claudeNew' }) },
  { pattern: 'прерви (клода|клауда|клада|клод|ответ)', make: () => ({ kind: 'claudeInterrupt' }) },
  { pattern: 'interrupt (claude|cloud)', make: () => ({ kind: 'claudeInterrupt' }) },

  // ЗАПИСЬ — кнопкой активного окна (диктофон, OBS), а не агентом: живой
  // журнал 29.09.2026 — «начни записывать» четыре минуты, «останови запись»
  // уходило в закрытие программы «запись». Кнопка ищется по синонимам на
  // языке интерфейса (запись → record → הקלט).
  { pattern: '(начни|начать|включи|запусти) (запись|записывать)', make: () => ({ kind: 'clickNamed', query: 'запись' }) },
  { pattern: '(останови|остановить|выключи|закончи|прекрати) запись', make: () => ({ kind: 'clickNamed', query: 'остановить' }) },
  { pattern: 'start recording', make: () => ({ kind: 'clickNamed', query: 'record' }) },
  { pattern: 'stop recording', make: () => ({ kind: 'clickNamed', query: 'stop' }) },

  // САЙТ ПО ИМЕНИ — раньше перехода к программе: «перейди на сайт гитхаб» не
  // окно. Живой журнал 28.09.2026: «открой сайт Netflix» ушло агенту на две
  // минуты. Адрес решает мост (openSite).
  { pattern: '(открой|зайди|перейди) [мне] [на] сайт {куда}', make: (s) => ({ kind: 'openSite', name: s.куда as string }) },
  { pattern: '(open|go) [to] [the] (site|website) {where}', make: (s) => ({ kind: 'openSite', name: s.where as string }) },

  // ВКЛАДКИ БЕЗ НАЗВАНИЯ — раньше всего про переключение, иначе общее правило
  // перехода к программе съедает «переключись на следующую вкладку».
  {
    pattern: '[переключи|переключись|перейди|вернись] [на] (следующую|следующая|дальше) вкладку',
    make: () => ({ kind: 'key', keys: 'ctrl+tab' }),
  },
  {
    pattern: '[переключи|переключись|перейди|вернись] [на] (предыдущую|предыдущая) вкладку',
    make: () => ({ kind: 'key', keys: 'ctrl+shift+tab' }),
  },
  { pattern: '(переключи|смени) вкладку', make: () => ({ kind: 'key', keys: 'ctrl+tab' }) },
  { pattern: '[открой] новую вкладку', make: () => ({ kind: 'key', keys: 'ctrl+t' }) },
  // «Закрой последнюю/текущую вкладку [в Edge]» — живой лог владельца
  // 26–27.09.2026: такие фразы уходили в разговор и к агенту на 35–94 с, а
  // одна кончилась «не получилось». «Последнюю» в них — только что открытую,
  // то есть текущую: так её понял и агент. Названный браузер — свой вывод
  // вперёд; незнакомое слово после «вкладку» — название вкладки, ей правила
  // нет, и фраза идёт агенту, как прежде («закрой вкладку PDFDIR»).
  ...Object.entries(БРАУЗЕРЫ_ПО_СЛОВАМ).map(
    ([браузер, слова]): Rule<DirectCommand> => ({
      pattern: `закрой [эту|это|текущую|активную|последнюю] вкладку [в] [браузере] (${слова.join('|')})`,
      make: () => ({ kind: 'key', keys: 'ctrl+w', browser: браузер }),
    }),
  ),
  ...Object.entries(БРАУЗЕРЫ_ПО_СЛОВАМ).map(
    ([браузер, слова]): Rule<DirectCommand> => ({
      pattern: `close [the] [this|current|active|last] tab [in] [the] [browser] (${слова.join('|')})`,
      make: () => ({ kind: 'key', keys: 'ctrl+w', browser: браузер }),
    }),
  ),
  { pattern: 'закрой [эту|это|текущую|активную|последнюю] вкладку [в] [браузере]', make: () => ({ kind: 'key', keys: 'ctrl+w' }) },
  { pattern: 'close [the] [this|current|active|last] tab [in] [the] [browser]', make: () => ({ kind: 'key', keys: 'ctrl+w' }) },
  { pattern: 'верни вкладку', make: () => ({ kind: 'key', keys: 'ctrl+shift+t' }) },

  // ВКЛАДКА С НАЗВАНИЕМ — это переход к программе.
  {
    pattern: '(переключи|переключись|перейди|вернись) [на|в|к] вкладку {куда}',
    // «С Инбар» — предлог, а не часть имени. В шаблон его не взять: слова
    // сверяются по основе, и необязательное «с» съело бы начало «сайта».
    make: (s) => ({ kind: 'focus', title: (s.куда as string).replace(/^(?:с|со)\s+/u, '') }),
  },
  {
    pattern: '(переключи|переключись) вкладку на {куда}',
    make: (s) => ({ kind: 'focus', title: s.куда as string }),
  },

  // ОКНО ЦЕЛИКОМ.
  // «Сверни» само по себе — про окно; «убери» — нет.
  //
  // В прежнем правиле всё после глагола было необязательным, и голое «убери»
  // или «убери это» сворачивало окно. В режиме диктовки человек сказал «убери
  // это», ожидая отмены, — и окно исчезло. У «сверни» другого смысла нет, а
  // «убери» требует слова «окно».
  {
    pattern: '[пожалуйста] сверни [это|эту] [окно]',
    make: () => ({ kind: 'key', keys: 'win+down' }),
  },
  {
    pattern: '[пожалуйста] убери [это|эту] окно',
    make: () => ({ kind: 'key', keys: 'win+down' }),
  },
  {
    pattern: '[пожалуйста] (разверни|раскрой) [это|эту] [окно]',
    make: () => ({ kind: 'key', keys: 'win+up' }),
  },
  { pattern: 'закрой [это] окно', make: () => ({ kind: 'key', keys: 'alt+f4' }) },
  // «Сверни Edge» — свернуть названное окно, а не переднее. Живой журнал
  // 28.09.2026: ушло агенту на 44 с. «Сверни все окна» — рабочий стол, и это
  // правило стоит раньше: иначе «все окна» стало бы названием окна.
  { pattern: 'сверни (все|всё) [окна]', make: () => ({ kind: 'key', keys: 'win+d' }) },
  // «Сверни меню пуск» (живой журнал 29.09.2026) — не окно по названию, а
  // «Пуск»/поиск Windows поверх всего: закрывается Escape.
  { pattern: '(сверни|закрой|убери|спрячь) [меню] (пуск|поиск)', make: () => ({ kind: 'key', keys: 'escape' }) },
  { pattern: 'сверни [окно] {куда}', make: (s) => ({ kind: 'minimize', title: s.куда as string }) },

  // ПРОКРУТКА: направление словом, а не таблицей форм.
  {
    pattern: '(прокрути|пролистай|промотай) [страницу] вниз',
    make: () => ({ kind: 'scroll', amount: -3 }),
  },
  {
    pattern: '(прокрути|пролистай|промотай) [страницу] вверх',
    make: () => ({ kind: 'scroll', amount: 3 }),
  },

  // ПО-АНГЛИЙСКИ. Те же семейства; слова английские совпадают как написаны.
  { pattern: '[switch|go] [to] [the] next tab', make: () => ({ kind: 'key', keys: 'ctrl+tab' }) },
  { pattern: '[switch|go] [to] [the] (previous|last) tab', make: () => ({ kind: 'key', keys: 'ctrl+shift+tab' }) },
  { pattern: '(open|new) [a] [new] tab', make: () => ({ kind: 'key', keys: 'ctrl+t' }) },
  { pattern: 'close [this|the] tab', make: () => ({ kind: 'key', keys: 'ctrl+w' }) },
  {
    pattern: '(switch|go) [to] [the] tab {where}',
    make: (s) => ({ kind: 'focus', title: s.where as string }),
  },
  // `minimize` само по себе про окно, `hide` — нет: в английском справочнике
  // «hide it» это команда Блендера, и одинокое «hide» от распознавателя
  // сворачивало окно.
  { pattern: 'minimize [this|the] [window]', make: () => ({ kind: 'key', keys: 'win+down' }) },
  { pattern: 'minimize (all|every) [windows]', make: () => ({ kind: 'key', keys: 'win+d' }) },
  { pattern: '(close|hide|minimize) [the] (start|search) [menu]', make: () => ({ kind: 'key', keys: 'escape' }) },
  { pattern: 'minimize [the] {where}', make: (s) => ({ kind: 'minimize', title: s.where as string }) },
  { pattern: 'hide [this|the] window', make: () => ({ kind: 'key', keys: 'win+down' }) },
  { pattern: '(maximize|expand) [this|the] [window]', make: () => ({ kind: 'key', keys: 'win+up' }) },
  { pattern: 'close [this|the] window', make: () => ({ kind: 'key', keys: 'alt+f4' }) },
  { pattern: 'scroll [the] [page] down', make: () => ({ kind: 'scroll', amount: -3 }) },
  { pattern: 'scroll [the] [page] up', make: () => ({ kind: 'scroll', amount: 3 }) },
  {
    pattern: '(switch|go|jump) (to|back) [to] [the] {where}',
    make: (s) => ({ kind: 'focus', title: s.where as string }),
  },
  {
    pattern: '(show|focus) [the] window {where}',
    make: (s) => ({ kind: 'focus', title: s.where as string }),
  },

  // ПЕРЕХОД К ПРОГРАММЕ — последним: самое общее правило.
  {
    pattern: '(переключись|переключи|перейди|вернись) (на|в) {куда}',
    make: (s) => ({ kind: 'focus', title: s.куда as string }),
  },
  { pattern: 'покажи окно {куда}', make: (s) => ({ kind: 'focus', title: s.куда as string }) },
];

function readDirect(phrase: string): DirectCommand | null {
  if (!phrase) return null;

  const repeated = readRepeat(phrase);
  if (repeated) return repeated;

  // Вкладка по направлению — даже с искажённым словом, раньше грамматики.
  const поНаправлению = вкладкаПоНаправлению(phrase);
  if (поНаправлению) return поНаправлению;

  const громкость = громкостьЧислом(phrase);
  if (громкость) return громкость;

  // Грамматика раньше таблиц: она покрывает формы, которых в таблице нет.
  const поГрамматике = firstMatch(ПРАВИЛА, phrase);
  if (поГрамматике) return поГрамматике;

  // Ссылка по номеру — раньше «нажми на …». Иначе «нажми на третью ссылку»
  // искало бы на экране кнопку с надписью «третью ссылку» и не находило.
  const ссылка = разобратьСсылку(phrase);
  if (ссылка) return ссылка;

  const encore = readEncore(phrase);
  if (encore) return encore;

  // Включение режима — РАНЬШЕ разбора диктуемого текста.
  //
  // «Печатай за мной» это просьба включить диктовку, а не напечатать слова «за
  // мной». Разбор текста стоял первым и съедал команду: сквозная проверка
  // поймала это первой же строкой.
  if (DICTATION_ON.includes(phrase)) return { kind: 'dictation', on: true };
  if (DICTATION_OFF.includes(phrase)) return { kind: 'dictation', on: false };

  // Настройки — до таблицы клавиш.
  //
  // «Громче» в той таблице означает системную громкость, и это правильно.
  // Наши фразы длиннее и однозначнее, но проверить их надо раньше, чтобы
  // разбор не откусил от них знакомое слово.
  const настройка = НАСТРОЙКИ_ГОЛОСОМ[phrase];
  if (настройка) return { kind: 'setting', ...настройка };

  // Диктовка проверяется до таблиц: у неё есть хвост, и точное совпадение
  // здесь неприменимо.
  const dictated = readDictation(phrase);
  if (dictated) return dictated;

  const key = KEYS[stripPressVerb(phrase)] ?? KEYS[phrase];
  if (key) return { kind: 'key', keys: key };

  // Сочетание клавиш словами — до клика по названию: «нажми Alt Tab» (живой
  // журнал 30.09.2026) искало на экране кнопку с названием «alt».
  const combo = readKeyCombo(phrase);
  if (combo) return combo;

  const amount = SCROLLS[phrase];
  if (amount !== undefined) return { kind: 'scroll', amount };

  const click = CLICKS[phrase];
  if (click) return { kind: 'click', ...click };

  if (LONG_SPEECH.includes(phrase)) return { kind: 'longSpeech' };

  const focus = readFocus(phrase);
  if (focus) return focus;

  if (HELP_ON.includes(phrase)) return { kind: 'help', on: true };
  if (HELP_OFF.includes(phrase)) return { kind: 'help', on: false };

  if (LOG_ON.includes(phrase)) return { kind: 'log', on: true };
  if (LOG_OFF.includes(phrase)) return { kind: 'log', on: false };

  if (WHERE.includes(phrase)) return { kind: 'where' };

  if (MODE_SHOW.includes(phrase)) return { kind: 'mode', show: true };
  if (MODE_QUIET.includes(phrase)) return { kind: 'mode', show: false };

  if (GRID_ON.includes(phrase)) return { kind: 'grid', on: true };
  if (GRID_OFF.includes(phrase)) return { kind: 'grid', on: false };

  // Аварийный выключатель проверяется раньше остальных: если он когда-нибудь
  // столкнётся с чужой фразой, выиграть должен он.
  if (KILL_ALL.includes(phrase)) return { kind: 'selfDestruct' };

  if (FORGET_TALK.includes(phrase)) return { kind: 'forgetTalk' };

  if (DOTA_FULL.includes(phrase)) return { kind: 'dotaOverlay', mode: 'full' };
  if (DOTA_SILENT.includes(phrase)) return { kind: 'dotaOverlay', mode: 'silent' };
  if (DOTA_OFF.includes(phrase)) return { kind: 'dotaOverlay', mode: 'off' };

  const refine = readRefine(phrase);
  if (refine) return refine;

  const named = readClickNamed(phrase);
  if (named) return named;

  return null;
}

/**
 * «Прокрути вниз три раза» — та же команда, выполненная несколько раз.
 *
 * Хвост «N раз» отрезается, а остаток разбирается обычным путём. Диктовка
 * проверяется раньше, поэтому «напечатай три раза» остаётся диктовкой.
 */
function readRepeat(phrase: string): DirectCommand | null {
  const match =
    new RegExp('^(.+?)\\s+раз(?:а|ов)?$', 'u').exec(phrase) ??
    new RegExp('^(.+?)\\s+times$', 'u').exec(phrase) ??
    (phrase.endsWith(' twice') ? [phrase, `${phrase.slice(0, -' twice'.length)} two`] : null);
  if (!match) return null;

  const words = (match[1] as string).split(' ');

  // Число стоит в конце и может быть составным: «двадцать три раза». Сначала
  // пробуем два слова, потом одно — и берём тот разбор, при котором остаток
  // оказывается настоящей командой.
  for (const take of [2, 1]) {
    if (words.length <= take) continue;

    const times = parseSpokenNumber(words.slice(-take).join(' '));
    if (times === null || times < 2) continue;

    const inner = parseDirectCommand(words.slice(0, -take).join(' '));
    if (!inner) continue;
    if (inner.kind !== 'key' && inner.kind !== 'scroll' && inner.kind !== 'click') return null;

    return { kind: 'repeat', times: Math.min(times, MAX_REPEAT), command: inner };
  }

  return null;
}

/**
 * «Ещё раз» — то же самое ещё один раз.
 *
 * Счётчик повторов выше требует числа, и «прокрути вниз ещё раз» не разбиралось
 * вовсе — при том что при чтении страницы это самая частая фраза, какая есть.
 * Тридцать секунд через агента за один щелчок колеса.
 *
 * Повторяется только то, что вообще имеет смысл повторять. Для диктовки разбор
 * отступает: «напечатай привет ещё раз» — это слова, и терять их нельзя.
 */
function readEncore(phrase: string): DirectCommand | null {
  const words = phrase.split(' ');
  const last = words[words.length - 1];

  let tail = 0;
  if (last === 'раз' && words[words.length - 2] === 'еще') tail = 2;
  else if (last === 'еще') tail = 1;
  else if (last === 'again') tail = 1;
  else if (words.slice(-3).join(' ') === 'one more time') tail = 3;
  if (tail === 0) return null;

  const inner = parseDirectCommand(words.slice(0, -tail).join(' '));
  if (!inner) return null;
  if (inner.kind !== 'key' && inner.kind !== 'scroll' && inner.kind !== 'click') return null;
  return inner;
}

function readRefine(phrase: string): DirectCommand | null {
  const words = phrase.split(' ');
  if (!REFINE_PREFIXES.includes(words[0] ?? '')) return null;

  const sub = parseSpokenNumber(words.slice(1).join(' '));
  if (sub === null || sub < 1 || sub > 9) return null;
  return { kind: 'gridRefine', sub };
}

function readClickNamed(phrase: string): DirectCommand | null {
  const words = phrase.split(' ');
  const verb = words[0] ?? '';
  if (!CLICK_PREFIXES.includes(verb)) return null;

  const rest = words.slice(1).filter((word) => !CLICK_GLUE.includes(word));
  if (rest.length === 0) return null;

  // Длинный хвост — это описание работы, а не название кнопки: «кликни туда,
  // где написано, что доставка бесплатная» разбирать здесь нечем.
  if (rest.length > 4) return null;

  // Число — это номер клетки сетки, а не название кнопки.
  const cell = parseSpokenNumber(rest.join(' '));
  if (cell !== null && cell >= 1 && cell <= GRID_CELLS) return { kind: 'gridClick', cell };

  return { kind: 'clickNamed', query: rest.join(' ') };
}

/**
 * Вкладка по направлению — по началу слова, а не по точной форме.
 *
 * Живой журнал 28.09.2026: «вернись на предбывающую вкладку» (сказано
 * «предыдущую») не совпало с правилом и ушло в переход к ОКНУ «предбывающую
 * вкладку» — «не нашёл окно»; «переключительно предыдущую вкладку в
 * браузере» ушло агенту на полторы минуты. Слово со словом «вкладку» узнаётся
 * по основе: «пред…», «прошл…», «прежн…» — назад, «след…» — вперёд; глагол —
 * по началу («переключ…», «перейд…», «верн…»).
 */
const ВКЛАДКА_ПО_НАПРАВЛЕНИЮ =
  /^(?:(?:переключ|перейд|верн)\S*\s+)?(?:(?:на|в|к)\s+)?(пред|прошл|прежн|след)\S*\s+вкладк\S*(?:\s+в\s+браузере)?$/u;

function вкладкаПоНаправлению(phrase: string): DirectCommand | null {
  const found = ВКЛАДКА_ПО_НАПРАВЛЕНИЮ.exec(phrase);
  if (!found) return null;
  return { kind: 'key', keys: found[1] === 'след' ? 'ctrl+tab' : 'ctrl+shift+tab' };
}

/**
 * Громкость системы числом: «поставь громкость на 70», «звук до 30 процентов».
 *
 * Живой журнал 28.09.2026: «сделай звук потише, опусти на 70» ушло агенту —
 * 48 секунд на то, что система делает мгновенно. После «на/до» — только
 * число: «звук на компьютере» числом не станет.
 */
const ГРОМКОСТЬ_RU =
  /^(?:(?:сделай|поставь|установи|выстави|выставь|убавь|прибавь|опусти|подними|измени|верни)\s+)?(?:звук|громкость)\s+(?:(?:на|до)\s+)?(.+?)(?:\s+процент\S*)?$/u;
const ГРОМКОСТЬ_EN = /^(?:(?:set|turn|put|change)\s+)?(?:the\s+)?volume\s+(?:(?:to|at)\s+)?(.+?)(?:\s+percent)?$/u;

function громкостьЧислом(phrase: string): DirectCommand | null {
  const found = ГРОМКОСТЬ_RU.exec(phrase) ?? ГРОМКОСТЬ_EN.exec(phrase);
  const число = found?.[1];
  if (!число) return null;
  const толькоЧисло = число.split(' ').every((слово) => /^\d+$/u.test(слово) || parseSpokenNumber(слово) !== null);
  if (!толькоЧисло) return null;
  const level = parseSpokenNumber(число);
  return level !== null && level >= 0 && level <= 100 ? { kind: 'volume', level } : null;
}

/** Как распознаватель пишет «Claude»: клод, клоду, клауд, клад, cloud. */
const CLAUDE_СЛОВОМ = String.raw`(?:клод|клауд|клад|клот|claude|cloud|clod)(?:у|а|е|ом)?(?!\p{L})`;
const НАПИШИ_CLAUDE = new RegExp(
  String.raw`^(?:напиши|скажи|передай|отправь|спроси|попроси)\s+` + CLAUDE_СЛОВОМ + String.raw`[\s,:.!—-]*(\S.*)$`,
  'isu',
);
const TELL_CLAUDE = new RegExp(
  String.raw`^(?:tell|ask|write to|message|send to)\s+` + CLAUDE_СЛОВОМ + String.raw`[\s,:.!—-]*(\S.*)$`,
  'isu',
);
const ОБРАЩЕНИЕ = new RegExp(String.raw`^(?:${[...WAKE_WORD_VARIANTS, 'jarvis'].join('|')})[\s,.!]+`, 'iu');

/**
 * «Напиши клоду: почини сборку» — текст в открытую сессию приложения Claude.
 * Получатель — Claude, а не человек, поэтому это не «общение с людьми».
 */
function readClaudeSend(utterance: string): DirectCommand | null {
  const фраза = utterance.trim().replace(ОБРАЩЕНИЕ, '');
  const найдено = НАПИШИ_CLAUDE.exec(фраза) ?? TELL_CLAUDE.exec(фраза);
  // «Tell Claude to run the tests» — Claude получает «run the tests».
  const text = найдено?.[1]?.replace(/^(?:to|that)\s+/iu, '').trim();
  return text ? { kind: 'claudeSend', text } : null;
}

function readFocus(phrase: string): DirectCommand | null {
  for (const prefix of FOCUS_PREFIXES) {
    if (!phrase.startsWith(`${prefix} `)) continue;

    const title = phrase.slice(prefix.length + 1).trim();
    // Длинный хвост — это описание работы, а не имя окна.
    if (!title || title.split(' ').length > 3) return null;
    return { kind: 'focus', title };
  }
  return null;
}


function readDictation(phrase: string): DirectCommand | null {
  for (const prefix of DICTATION_PREFIXES) {
    if (!phrase.startsWith(`${prefix} `)) continue;

    const text = phrase.slice(prefix.length + 1).trim();
    if (!text) return null;

    // «Напиши письмо» — это заказ, а не диктовка. Такое уходит агенту.
    const first = text.split(' ')[0] ?? '';
    if (WRITTEN_THINGS.includes(first)) return null;

    return { kind: 'type', text };
  }
  return null;
}

/** Названия клавиш вслух → имена драйвера. Модификаторы — отдельно: они идут первыми. */
const МОДИФИКАТОРЫ: Record<string, string> = {
  ctrl: 'ctrl', control: 'ctrl', контрол: 'ctrl', контроль: 'ctrl', ктрл: 'ctrl', кантрол: 'ctrl',
  alt: 'alt', альт: 'alt', альтом: 'alt',
  shift: 'shift', шифт: 'shift', шифтом: 'shift',
  win: 'win', windows: 'win', виндовс: 'win', вин: 'win', виндоус: 'win',
};

const КЛАВИШИ_ВСЛУХ: Record<string, string> = {
  tab: 'tab', таб: 'tab', enter: 'enter', энтер: 'enter', ентер: 'enter', интер: 'enter',
  escape: 'escape', esc: 'escape', эскейп: 'escape', эскейпт: 'escape',
  space: 'space', пробел: 'space', спейс: 'space',
  delete: 'delete', делит: 'delete', backspace: 'backspace', бекспейс: 'backspace', бэкспейс: 'backspace',
  home: 'home', хоум: 'home', end: 'end', энд: 'end',
  up: 'up', вверх: 'up', down: 'down', вниз: 'down', left: 'left', влево: 'left', right: 'right', вправо: 'right',
  pageup: 'pageup', pagedown: 'pagedown',
};

/** Буква вслух → клавиша: латинская как есть, русская — по звучанию («т» — T). */
const БУКВА_ПО_ЗВУКУ: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'j', з: 'z', и: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
  п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ы: 'y', э: 'e', икс: 'x', эф: 'f', зет: 'z', ку: 'q',
};

const ЧИСЛА_F: Record<string, number> = {
  один: 1, два: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10, одиннадцать: 11, двенадцать: 12,
};

function клавишаВслух(слово: string): string | null {
  if (КЛАВИШИ_ВСЛУХ[слово]) return КЛАВИШИ_ВСЛУХ[слово] ?? null;
  const f = /^(?:f|ф)(\d{1,2})$/u.exec(слово);
  if (f && Number(f[1]) >= 1 && Number(f[1]) <= 12) return `f${f[1]}`;
  if (/^[a-z0-9]$/u.test(слово)) return слово;
  return БУКВА_ПО_ЗВУКУ[слово] ?? null;
}

/**
 * «Нажми альт таб», «контрол шифт т», «ctrl shift esc», «альт эф четыре».
 *
 * Сочетание — это хотя бы один модификатор и ровно одна клавиша после них.
 * Одиночные клавиши без модификатора знает таблица `KEYS`; здесь их не берём,
 * иначе «нажми т» стало бы буквой, а не кнопкой с таким названием.
 */
export function readKeyCombo(phrase: string): DirectCommand | null {
  // «Контрол плюс шифт плюс т» — «плюс» только разделитель.
  const слова = stripPressVerb(phrase)
    .split(/[\s+]+/u)
    .filter((w) => w && w !== 'плюс' && w !== 'plus');
  if (слова.length < 2 || слова.length > 5) return null;
  const модификаторы: string[] = [];
  let i = 0;
  for (; i < слова.length && МОДИФИКАТОРЫ[слова[i] ?? '']; i += 1) {
    const м = МОДИФИКАТОРЫ[слова[i] ?? ''] as string;
    if (!модификаторы.includes(м)) модификаторы.push(м);
  }
  if (модификаторы.length === 0) return null;
  const хвост = слова.slice(i);
  // «Эф четыре» — одна клавиша двумя словами.
  if (хвост.length === 2 && (хвост[0] === 'эф' || хвост[0] === 'f') && ЧИСЛА_F[хвост[1] ?? '']) {
    return { kind: 'key', keys: [...модификаторы, `f${ЧИСЛА_F[хвост[1] ?? '']}`].join('+') };
  }
  if (хвост.length !== 1) return null;
  const клавиша = клавишаВслух(хвост[0] ?? '');
  return клавиша ? { kind: 'key', keys: [...модификаторы, клавиша].join('+') } : null;
}

function stripPressVerb(phrase: string): string {
  const space = phrase.indexOf(' ');
  if (space === -1) return phrase;
  const first = phrase.slice(0, space);
  return PRESS_VERBS.includes(first) ? phrase.slice(space + 1) : phrase;
}

/**
 * Приводит услышанное к виду, в котором его можно сравнивать.
 *
 * Знаки препинания распознаватель расставляет как хочет, «ё» пишет то так, то
 * эдак, и вежливость вставляет человек. На смысл команды ничто из этого не
 * влияет.
 */
function normalise(utterance: string): string {
  let words = utterance
    .toLowerCase()
    .replace(/ё/gu, 'е')
    .replace(/[^\p{L}\p{N}\s+]/gu, ' ')
    .split(/\s+/u)
    .filter(Boolean);

  // Имя в начале — обращение, а не часть команды.
  //
  // Живой случай 20.09.2026: окно бодрствования уже открыто, человек всё
  // равно говорит «Джарвис, переключись на Riot Client» — так естественнее.
  // Имя оставалось в тексте, ни одна прямая команда не совпадала, и всё
  // уходило агенту: тридцать секунд вместо трёхсот миллисекунд. В журнале
  // это выглядело как «не переключает вкладки, не работает ничего».
  //
  // Режем только в начале: «напечатай джарвис молодец» — это содержание,
  // и трогать его нельзя.
  while (words.length > 1 && WAKE_WORD_VARIANTS.includes(words[0] as string)) {
    words = words.slice(1);
  }

  // Диктовка сохраняет слова как есть: в продиктованном тексте «пожалуйста»
  // может быть частью фразы.
  if (words.length > 0 && DICTATION_PREFIXES.includes(words[0] as string)) {
    return words.join(' ');
  }

  return stripFiller(words).join(' ');
}
