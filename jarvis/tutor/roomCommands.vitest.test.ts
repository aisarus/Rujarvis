import { expect, it } from 'vitest';

import { roomCommand } from './roomCommands';

it.each([
  ['Стоп!', 'stop'], ['Стобу.', 'stop'], ['Сто был.', 'stop'], ['сто был прав', null], ['столбик', null], ['сто', null], ['хватит', 'stop'], ['stop', 'stop'], ['тихо', 'stop'], ['Стом.', 'stop'], ['Стоун.', 'stop'], ['Подожди', 'pause'], ['wait', 'pause'], ['Продолжай', 'resume'],
  ['Повтори, пожалуйста.', 'repeat'], ['Ещё раз', 'repeat'], ['Помедленнее', 'slower'], ['speak slower', 'slower'], ['дай подсказку', 'hint'],
  ['Я не понял.', 'confused'], ['לא הבנתי', 'confused'], ['Давай закончим', 'end'], ["let's finish", 'end'],
  ['Подожди, а почему делим на пять?', null], ['я не понял, откуда четырнадцать', null], ['пять', null], ['да', null],
])('%s → %s', (said, command) => {
  expect(roomCommand(said as string)).toBe(command);
});

it.each(['Стогу.', 'Стогру', 'Стоду', 'Сток.', 'Стог', 'Стогну.', 'Top.', 'Sop it.', 'Stob.', 'Top please.', 'Том.', 'Жарис стоп.'])('«%s» поверх репетитора — «стоп», в свой ход — слово', (said) => {
  expect(roomCommand(said, true)).toBe('stop');
  expect(roomCommand(said)).toBeNull();
});

it.each(['Сто', 'Стол', 'Столбик', 'Стоит', 'Сто десять', 'Стоимость', 'Столько?', 'Стойка', 'Step.', 'Stock.', 'Topic.', 'Не стоп', 'Томск'])('«%s» и поверх репетитора — ответ, а не «стоп»', (said) => {
  expect(roomCommand(said, true)).toBeNull();
});
