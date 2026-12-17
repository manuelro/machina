// Generated framework output must not displace application code in planning or review.
const omitted = new Set(['node_modules', '.git', 'dist', '.next', '.cache', '.npm', '.venv', '__pycache__', '.npmrc']);
export function omitSourceEntry(name: string): boolean {
  return omitted.has(name) || name === '.env' || name.startsWith('.env.') || name.endsWith('.tsbuildinfo');
}
