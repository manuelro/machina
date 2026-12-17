// The README animation, scene by scene. `clip` is [scene second, recording second]; rows
// count from 0 in the recorded terminal. After a new recording, check the clip times.
export const scenes = [
  {seconds: 2.8, caption: 'Describe an app.', label: 'Your request',
    text: 'A habit tracker: add habits, mark them done today, see streaks, keep data after a reload, and reject blank names'},
  {seconds: 4.2, caption: 'Agree on what it must do.', clip: [[0, 3.2]], top: 12, rows: 12, scale: 1.27,
    focus: [[0, [12, 13, 14, 15, 16, 17]], [2.8, [23]]]},
  {seconds: 2.6, caption: 'The Builder says it’s done.', label: 'Builder’s reply',
    text: '“Built the habit tracker with tests for adding, streaks and name checks.”'},
  {seconds: 4.2, caption: 'The tests disagree.', clip: [[0, 5.52], [1, 6.4]], top: 5, rows: 7, scale: 1.34, zoom: .05,
    focus: [[0, [9]], [1, [9, 10], 'red']]},
  {seconds: 2.7, caption: 'The evidence goes back.', clip: [[0, 7.6]], top: 5, rows: 8, scale: 1.4,
    focus: [[0, [6, 7], 'red'], [1.2, [9, 10]]]},
  {seconds: 2.6, caption: 'Fixed, checked, accepted.', clip: [[0, 10.6]], top: 13, rows: 5, scale: 1.5,
    focus: [[0, 'all'], [.6, [14, 15, 16], 'green']]},
  {seconds: 3.6, caption: 'A working app.', app: [[0, 'before'], [1.3, 'after']]},
];
