// Creates an admin, or resets the password of an existing one.
// Usage: npm run create-admin -- you@example.com "a strong password"
import { bootstrap } from '../src/bootstrap.js';
import { db } from '../src/db.js';
import { createUser, hashPassword, endAllSessions } from '../src/auth.js';

const [email, password] = process.argv.slice(2);
if (!email || !password) {
  console.error('Usage: npm run create-admin -- you@example.com "a strong password"');
  process.exit(1);
}
await bootstrap();
const existing = db.get('SELECT * FROM users WHERE email = ?', email.toLowerCase());
if (existing) {
  db.update('users', existing.id, { role: 'admin', blocked: 0, password_hash: await hashPassword(password) });
  endAllSessions(existing.id);
  console.log(`${email} is an admin with the new password.`);
} else {
  await createUser({ email, password, name: 'Admin', role: 'admin', verified: true });
  console.log(`Admin account created for ${email}.`);
}
