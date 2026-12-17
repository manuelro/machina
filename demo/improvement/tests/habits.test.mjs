import test from 'node:test';
import assert from 'node:assert/strict';
import {addHabit, removeHabit, streak, toggleDay} from '../habits.js';

test('adds a habit to the list', () => {
  const habits = addHabit(addHabit([], 'Read'), 'Walk');
  assert.deepEqual(habits.map(habit => habit.name), ['Read', 'Walk']);
});

test('marks today done and counts the streak', () => {
  const [habit] = addHabit([], 'Read');
  const done = toggleDay([{...habit, days: ['2026-02-27', '2026-02-28']}], habit.id, '2026-03-01');
  assert.equal(streak(done[0].days, '2026-03-01'), 3);
  assert.equal(streak(done[0].days, '2026-03-02'), 3, 'still alive the next day');
  assert.equal(streak(done[0].days, '2026-03-03'), 0, 'broken after a missed day');
  assert.deepEqual(toggleDay(done, habit.id, '2026-03-01')[0].days, ['2026-02-27', '2026-02-28']);
});

test('rejects empty and blank names', () => {
  assert.throws(() => addHabit([], ''), /Enter a habit name/);
  assert.throws(() => addHabit([], '   '), /Enter a habit name/);
});

test('deletes only the chosen habit', () => {
  const [read, walk] = addHabit(addHabit([], 'Read'), 'Walk');
  assert.deepEqual(removeHabit([read, walk], read.id), [walk]);
  assert.deepEqual(removeHabit([read, walk], 'unknown'), [read, walk]);
});
