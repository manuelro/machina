// Turns a recording of the free demo into demo.gif, demo.mp4 and stills.
// Usage: node docs/media/compose.mjs <folder with recording.mp4 and runs/> [still seconds…]
import {createServer} from 'node:http';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {mkdirSync, readdirSync, readFileSync, rmSync} from 'node:fs';
import {dirname, extname, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)); const out = resolve(process.argv[2]); const stills = process.argv.slice(3).map(Number);
// playwright-core is not a dependency of Machina; install it next to the recording.
const {chromium} = createRequire(join(out, 'index.js'))('playwright-core');
const FPS = 30; const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], {stdio: 'inherit'});
const fresh = name => {const path = join(out, name); rmSync(path, {recursive: true, force: true}); mkdirSync(path); return path;};

const run = readdirSync(join(out, 'runs')).find(name => !name.startsWith('.'));
const roots = {'/out/': out, '/built/': join(out, 'runs', run, 'check-2', 'dist'), '/': here};
const types = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png'};
const server = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, 'http://x').pathname); const prefix = Object.keys(roots).find(key => path.startsWith(key));
  const file = resolve(roots[prefix], path.slice(prefix.length) || 'index.html');
  try {
    if (!file.startsWith(roots[prefix] + sep)) throw new Error('outside');
    const body = readFileSync(file); response.writeHead(200, {'content-type': types[extname(file)] ?? 'application/octet-stream'}); response.end(body);
  } catch {response.writeHead(404); response.end();}
});
await new Promise(done => server.listen(0, '127.0.0.1', done)); const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({channel: 'chrome'});
try {
  ffmpeg('-i', join(out, 'recording.mp4'), '-vf', 'fps=25', join(fresh('frames'), '%04d.png'));

  // The app this recording built, with a few days of sample habits already in it.
  const app = await browser.newPage({viewport: {width: 820, height: 370}, deviceScaleFactor: 3, colorScheme: 'dark'}); const shots = fresh('app');
  await app.addInitScript(() => {
    if (localStorage.getItem('habits')) return;
    const day = back => {const date = new Date(); date.setDate(date.getDate() - back); return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-');};
    const days = (from, count) => Array.from({length: count}, (_, index) => day(from + index));
    localStorage.setItem('habits', JSON.stringify([{id: 'a', name: 'Morning walk', days: days(0, 12)}, {id: 'b', name: 'Read 20 pages', days: days(1, 6)}, {id: 'c', name: 'Water the plants', days: days(0, 3)}]));
  });
  await app.goto(`${origin}/built/`); await app.screenshot({path: join(shots, 'before.png')});
  await app.getByRole('checkbox', {name: 'Read 20 pages'}).check(); await app.screenshot({path: join(shots, 'after.png')});

  const page = await browser.newPage({viewport: {width: 1280, height: 800}, deviceScaleFactor: 2});
  page.on('pageerror', error => {throw error;});
  await page.goto(`${origin}/stage.html`); await page.evaluate(() => window.ready); const duration = await page.evaluate(() => window.duration);
  const shoot = async (time, path) => {await page.evaluate(t => window.render(t), time); await page.screenshot({path});};
  if (stills.length) {const folder = fresh('stills'); for (const time of stills) await shoot(time, join(folder, `${time}.png`));}
  else {
    const folder = fresh('scenes');
    for (let frame = 0; frame < Math.round(duration * FPS); frame++) await shoot(frame / FPS, join(folder, `${String(frame).padStart(4, '0')}.png`));
    const input = ['-framerate', String(FPS), '-i', join(folder, '%04d.png')];
    ffmpeg(...input, '-vf', 'scale=1920:-2:flags=lanczos', '-c:v', 'libx264', '-crf', '18', '-preset', 'slow', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(out, 'demo.mp4'));
    ffmpeg(...input, '-filter_complex', 'fps=15,scale=1200:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle', '-loop', '0', join(out, 'demo.gif'));
  }
} finally {await browser.close(); server.close();}
