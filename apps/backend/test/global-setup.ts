import { execSync } from 'node:child_process';

/** Applique les migrations sur la base de TEST. Refuse toute base dont le nom ne contient pas « test ». */
export default function setup(): void {
  const url =
    process.env['TEST_DATABASE_URL'] ?? 'postgresql://postgres@127.0.0.1:55432/relais_test';
  const name = new URL(url).pathname.slice(1);
  if (!name.includes('test')) {
    throw new Error(`Base « ${name} » refusée : le nom doit contenir « test ».`);
  }
  execSync('pnpm exec prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });
}
