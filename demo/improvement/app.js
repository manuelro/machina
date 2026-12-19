import {addHabit, localDate, removeHabit, streak, toggleDay} from './habits.js';

const KEY = 'habits';
const form = document.querySelector('#add');
const input = document.querySelector('#name');
const error = document.querySelector('#error');
const list = document.querySelector('#habits');

let habits = [];
try {habits = JSON.parse(localStorage.getItem(KEY)) ?? [];} catch { /* start empty if saved data is unreadable */ }

function update(next) {
  habits = next;
  localStorage.setItem(KEY, JSON.stringify(habits));
  render();
}

function render() {
  const today = localDate();
  document.querySelector('#empty').hidden = habits.length > 0;
  list.replaceChildren(...habits.map(habit => {
    const done = document.createElement('input');
    done.type = 'checkbox';
    done.id = habit.id;
    done.checked = habit.days.includes(today);
    done.addEventListener('change', () => {
      update(toggleDay(habits, habit.id, localDate()));
      document.getElementById(habit.id)?.focus();
    });
    const name = document.createElement('span');
    name.className = 'habit';
    name.textContent = habit.name;
    const days = streak(habit.days, today);
    const count = document.createElement('span');
    count.textContent = `${days}-day streak`;
    const label = document.createElement('label');
    label.append(done, name, count);
    const item = document.createElement('li');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Delete';
    remove.setAttribute('aria-label', `Delete ${habit.name}`);
    remove.addEventListener('click', () => {
      if (!confirm(`Delete "${habit.name}" and its streak? This cannot be undone.`)) return;
      update(removeHabit(habits, habit.id));
      input.focus();
    });
    item.append(label, remove);
    return item;
  }));
}

form.addEventListener('submit', event => {
  event.preventDefault();
  try {
    update(addHabit(habits, input.value));
    input.value = '';
    error.textContent = '';
    input.removeAttribute('aria-invalid');
  } catch (cause) {
    error.textContent = cause.message;
    input.setAttribute('aria-invalid', 'true');
  }
  input.focus();
});

render();
