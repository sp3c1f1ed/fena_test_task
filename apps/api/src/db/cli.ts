import { loadConfig } from '../config';
import { createDatabase } from './database';
import { dropAll, migrateToLatest } from './migrate';
import { seed } from './seed';

const command = process.argv[2];
const config = loadConfig();
const db = createDatabase(config.DATABASE_URL, 1);

try {
  switch (command) {
    case 'migrate': {
      const applied = await migrateToLatest(db);
      console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Already up to date.');
      break;
    }
    case 'seed': {
      const counts = await seed(db);
      console.log(
        `Seeded ${counts.customers} customers and ${counts.products} products (existing rows kept).`,
      );
      break;
    }
    case 'reset': {
      await dropAll(db);
      await migrateToLatest(db);
      const counts = await seed(db);
      console.log(`Database reset: ${counts.customers} customers, ${counts.products} products.`);
      break;
    }
    default:
      console.error('Usage: cli.ts migrate | seed | reset');
      process.exitCode = 1;
  }
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
