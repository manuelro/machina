// Habit rules, kept free of the page so they can be tested directly.
// A habit is {id, name, days}; days holds local dates such as "2026-01-31".

export function localDate(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function dayBefore(day) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

export function addHabit(habits, name) {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Enter a habit name.');
  return [...habits, {id: crypto.randomUUID(), name: trimmed, days: []}];
}

export function removeHabit(habits, id) {
  return habits.filter(habit => habit.id !== id);
}

export function toggleDay(habits, id, day) {
  return habits.map(habit => habit.id !== id ? habit : {
    ...habit, days: habit.days.includes(day) ? habit.days.filter(item => item !== day) : [...habit.days, day],
  });
}

/** Consecutive days up to today. A streak survives until today is over. */
export function streak(days, today) {
  let day = days.includes(today) ? today : dayBefore(today);
  let count = 0;
  while (days.includes(day)) {count++; day = dayBefore(day);}
  return count;
}
