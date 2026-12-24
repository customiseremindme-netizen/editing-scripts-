import { db, migrate } from './db.js';
import { config } from './config.js';
import { createUser } from './auth.js';
import { now } from './util.js';

const CATEGORIES = [
  ['Illustrator', 'illustrator', 'Scripts and skills that take the repeat work out of Adobe Illustrator.'],
  ['Photoshop', 'photoshop', 'Batch tools and actions for editing, resizing and exporting in Photoshop.'],
  ['Excel automations', 'excel', 'Workbooks and macros that do the copying, cleaning and adding up for you.'],
  ['Business tools', 'business-tools', 'Invoice creators, calculators and trackers for small businesses.'],
  ['AI skills', 'ai-skills', 'Ready-made skill files that teach an AI assistant how to do a job your way.'],
];

const FAQS = [
  ['What do I get in a pack?', 'Every tool listed on the pack page, for one price. You download them together in one ZIP with a folder for each tool, or one file at a time.'],
  ['How do I get my files after paying?', 'The download button appears on your order page as soon as the payment is confirmed. We also email you the link. If you have an account, your packs stay there too.'],
  ['Do I need to install anything?', 'It depends on the tool. Scripts run inside Illustrator or Photoshop, workbooks open in Microsoft Excel, and browser tools open in any modern browser. Every page lists what you need before you buy.'],
  ['Can I buy one tool instead of a pack?', 'Yes, if the tool has its own price on its page. The others only come in packs.'],
  ['Can I use the tools for client work?', 'Yes. You can use anything you buy in your own work and in paid work for clients. You cannot resell or share the files themselves. The licence page has the details.'],
  ['Do I get updates?', 'Yes. When we improve a tool, the new version replaces the old one in your order at no extra cost. If the pack page says new tools are included, anything we add to the pack later appears in your order too.'],
  ['What if it does not work for me?', 'Write to us with your order number and what went wrong. If we cannot get it working on a supported version, we refund you.'],
  ['Can I get a GST invoice?', 'Enter your company name and GSTIN at checkout and they will be printed on the invoice. You can open and save the invoice from your order page.'],
];

const PAGES = [
  ['Licence', 'licence', `When you buy a pack or a tool you get a personal, non-exclusive licence to use it.

## You can

- Use it for your own work and for paid client work
- Install it on every computer you personally use
- Change it to suit how you work

## You cannot

- Resell, share, upload or give away the files, changed or unchanged
- Use one licence for a whole team. Buy one for each person who uses it
- Split up a pack and pass parts of it on
- Present the tools as your own work

If you need a team or company licence, contact us and we will arrange one.`],
  ['Refund policy', 'refunds', `Our packs and tools are digital files, so they cannot be returned once downloaded. We still want you to be happy with what you bought.

## When we refund

- A file is broken or incomplete and we cannot fix it
- A tool does not do what its page says, on a version it says it supports
- You were charged twice for the same order

## When we do not refund

- You changed your mind after downloading
- You are using software or a version not listed under "What you need"

## How to ask

Write to us within 7 days of buying, with your order number and a short description or screenshot of the problem. We reply within 2 working days. Approved refunds go back to the original payment method, usually within 5 to 7 working days.`],
  ['Delivery', 'delivery', `Everything in this store is a digital download. Nothing is posted.

- **Online payments:** your download button appears on the order page as soon as the payment is confirmed, usually within a minute.
- **Direct UPI transfers:** we check these by hand and release your files after we find the payment, normally within one working day.

We also email you a link to your order. If you do not see it, check your spam folder or use the [Find my order](/find-order) page.`],
  ['Terms of sale', 'terms', `These terms apply when you use this store or buy from it.

## Orders

An order is complete when we confirm your payment. If a price is clearly wrong because of a mistake, we may cancel the order and refund you in full.

## Prices

Prices are in Indian rupees. Any tax that applies is included in the price shown.

## Using what you buy

Your rights to use what you buy are set out in the [licence](/info/licence). Product names such as Adobe Illustrator, Adobe Photoshop and Microsoft Excel belong to their owners. We are not connected with or endorsed by them.

## Our responsibility

Keep a backup of your own files before running any script, macro or automation on them. We are not responsible for lost work or indirect losses. Our total responsibility for any order is limited to what you paid for it.

## Law

These terms are governed by the laws of India.`],
  ['Privacy', 'privacy', `This page explains what we collect and why.

## What we collect

- **When you order:** your name, email, phone number, state, and company details if you give them. We use these to deliver your files, make your invoice and help you if something goes wrong.
- **When you download:** the time and your IP address, to spot shared links.
- **When you write to us or join the mailing list:** the details you enter.

Card and bank details go directly to our payment provider. We never see or store them.

## Cookies

We use cookies only to keep you signed in and remember your cart. There are no advertising cookies.

## Who we share it with

Our payment provider, our email provider and our web host, so they can do their part. We do not sell your information.

## Your choices

Contact us to see, correct or delete your information. We have to keep invoices for as long as tax law requires.`],
];

export async function bootstrap() {
  migrate();
  const isNew = db.tx(() => {
    if (db.get("SELECT 1 FROM settings WHERE key = '_installed'")) return false;
    CATEGORIES.forEach(([name, slug, description], i) => db.insert('categories', { name, slug, description, sort: i + 1 }));
    FAQS.forEach(([question, answer], i) => db.insert('faqs', { question, answer, sort: i + 1 }));
    PAGES.forEach(([title, slug, body], i) => db.insert('pages', { title, slug, body, sort: i + 1, updated_at: now() }));
    db.insert('settings', { key: '_installed', value: now() });
    return true;
  });
  if (isNew && config.samples) await (await import('./samples.js')).addSamples();
  if (!db.get("SELECT 1 FROM users WHERE role = 'admin'")) {
    if (config.admin.email && config.admin.password) {
      await createUser({ ...config.admin, name: 'Admin', role: 'admin', verified: true });
      console.log(`Admin account created for ${config.admin.email}. Sign in at ${config.baseUrl}/admin`);
    } else {
      console.warn(config.setupKey
        ? 'No admin account yet. Open /admin/setup/ followed by your SETUP_KEY to choose a sign-in.'
        : 'No admin account yet. Set SETUP_KEY, or ADMIN_EMAIL and ADMIN_PASSWORD, and restart. Or run: npm run create-admin');
    }
  }
}
