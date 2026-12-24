// Creates an admin, or resets the password of an existing one.
// Usage: npm run create-admin -- you@example.com "a strong password"
import { bootstrap } from '../src/bootstrap.js';
import { makeAdmin } from '../src/auth.js';

const [email, password] = process.argv.slice(2);
if (!email || !password) {
  console.error('Usage: npm run create-admin -- you@example.com "a strong password"');
  process.exit(1);
}
await bootstrap();
await makeAdmin(email, password);
console.log(`${email} can now sign in as an admin with that password.`);
