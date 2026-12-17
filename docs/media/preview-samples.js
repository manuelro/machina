// Layout samples only; exports always use the actual recording and app screenshots.
export function sampleImage(scene, src, tokens) {
  const canvas = document.createElement('canvas');
  canvas.width = 2160; canvas.height = 2000;
  const ctx = canvas.getContext('2d');
  const token = name => tokens.getPropertyValue(name).trim();
  ctx.fillStyle = token('--card-background'); ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.font = '40px Menlo, monospace'; ctx.textBaseline = 'top';
  const lines = scene.app ? [
    'HABIT TRACKER', '', 'Small habits. Longer streaks.', '',
    '✓  Morning walk                 12 days',
    `${src.includes('after') ? '✓' : '☐'}  Read 20 pages                 ${src.includes('after') ? 7 : 6} days`,
    '✓  Water the plants              3 days',
  ] : scene.caption.includes('Agree') ? [
    'Habit tracker with daily streaks', '',
    'AC-01  Add a habit by name', 'AC-02  Mark today done and show streaks',
    'AC-03  Reject blank names with a message', 'AC-04  Keep data after a reload',
    'AC-05  Build as a static app', '', '', '', '', 'Build it',
  ] : scene.caption.includes('accepted') ? [
    '✔ Round 2', '✔ Build passed', '✔ Tests passed', '✔ App creation complete', '',
  ] : scene.caption.includes('evidence') ? [
    'Round 1', '✖ Factory test check failed', '✖ AC-03 rejects empty and blank names', '',
    'Revision needed: Tests failed', 'Evidence sent back to the Builder', '', '',
  ] : [
    'Round 1', '✔ Build passed', '', 'Running tests…',
    '✖ AC-03 rejects empty and blank names', 'Missing expected exception.', '',
  ];
  const top = scene.app ? 100 : scene.top * 60 + 40;
  lines.forEach((line, i) => {
    ctx.fillStyle = line.startsWith('✖') ? token('--error') : line.startsWith('✔') || line.startsWith('✓') ? token('--success') : token('--text');
    ctx.fillText(line, 40, top + i * 60);
  });
  canvas.src = canvas.toDataURL();
  return canvas;
}
