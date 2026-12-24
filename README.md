# Packful

An online store that sells digital tools in packs: Illustrator and Photoshop scripts, Excel automations, invoice and business tools, and AI skills. It comes with an admin dashboard. The name and colours are yours to change in **Admin > Settings**.

**Buyers can** compare packs, open any tool to see what it does, use coupons, pay by Razorpay or direct UPI, download everything in one ZIP, get a GST invoice, leave reviews, and find past orders with or without an account.

**You can** build packs, manage tools, files, pictures, categories, orders, refunds, customers, coupons, reviews, messages, policy pages, FAQs, tax and store details from `/admin`.

## How packs work

- **A tool** is one script, workbook or skill, with its files. Add your tools first.
- **A pack** is a set of tools with one price. Tick the tools that go in it, set the price and make it live.
- **The main pack** leads the home page and the button at the top of every page. Only one pack can be the main one.
- **A tool can be in several packs.** Update its files once and every buyer gets the new version.
- **Single sales are optional.** Tick "Also sell it on its own" to give a tool its own price, or a price of 0 to give it away.
- **New tools for earlier buyers.** With this on, a tool you add to a pack later also appears in orders people already placed. Taking a tool out of a pack never takes it away from someone who bought it.
- **Every pack has a buy link**, such as `/buy/design-pack`, that opens the checkout straight away. Use it in your bio, WhatsApp messages and ads.

## Run it on your computer

You need [Node.js](https://nodejs.org) 22.13 or newer. There is no separate database to install.

1. Install the packages: `npm install`
2. Create a file called `.env` with:

   ```
   ADMIN_EMAIL=you@example.com
   ADMIN_PASSWORD=choose-a-password
   TEST_PAYMENTS=true
   ```

3. Add the sample tools and packs (optional): `npm run seed`
4. Start the store: `npm start`

Open <http://localhost:3000> for the store and <http://localhost:3000/admin> for the dashboard. `TEST_PAYMENTS` adds a payment option that completes an order without moving money. It never works when `NODE_ENV=production`.

## Put it online

The store needs a host that runs Node.js apps, such as Hostinger web or cloud hosting, or a VPS. The entry file is `server.js`, there is no build step, and the app type is Express.

1. Set the environment variables from [`.env.example`](.env.example) in your hosting panel. Never put real keys in this repository.
   - `DATA_DIR` is where orders, customers and tool files live. Use a folder **outside the app folder**, for example `/home/your-user/store-data`. A new deploy replaces the app folder. The store creates the folder itself.
   - `SETUP_KEY` is a long random text. It lets you choose your own sign-in in the next step.
2. Deploy, then open `https://your-domain/admin/setup/YOUR-SETUP-KEY` and choose your email and password. The link works once.
3. Work through the "Before you open the store" list on the dashboard.

Lost the password? Put a new `SETUP_KEY` in the hosting panel and open the link with that key.

When you move to another domain, change `BASE_URL` too. Links in emails and on invoices start with it. While the store runs on a free `hostingersite.com` address, search engines are asked to skip it.

Tool files are uploaded in small pieces, so a host that stops long requests (Hostinger does after 120 seconds) cannot cut off a big one.

Start the live store with an empty data folder. Test orders use up invoice numbers and count in the revenue chart.

Run one copy of the app only. The database is a single file and the sign-in limits are kept in memory.

### Razorpay

1. In the Razorpay dashboard, create API keys and set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`. Use test keys first.
2. Add a webhook to `https://your-domain/webhooks/razorpay` with the events `payment.captured`, `order.paid` and `refund.processed`. Put its secret in `RAZORPAY_WEBHOOK_SECRET`. The webhook completes an order even if the buyer closes the page after paying.
3. Make one test purchase and one refund before you switch to live keys.

### Email

Set the `SMTP_*` values for any mailbox, then use **Settings > Email > Send a test email**. Without them, buyers can still download from the order page, but no emails go out. Copies are saved in the data folder under `outbox`.

### Backups

**Settings > Backup** in the dashboard downloads one ZIP with everything: database, tool files and pictures. To go back to it, unzip it into an empty folder, set `DATA_DIR` to that folder and restart the app.

## Good to know

- **Tool files:** upload them in the dashboard. Do not add paid files to this repository. Anyone can read a public repository, including the samples in `samples/`.
- **Policy pages and FAQs** are drafts. Read and edit them in **Pages and FAQ** before you open.
- **Prices include GST.** Turning GST on changes how the invoice breaks down the total, not what the buyer pays. Confirm your rate and SAC code with your accountant.
- **Refunds** do not create a GST credit note. Make those in your accounting software.
- **Forgot the admin password?** On the server, run `npm run create-admin -- you@example.com "new password"`.

## For developers

| Folder | What is in it |
| --- | --- |
| `src/` | Express app: `routes/` for pages, `services/` for packs, orders, payments, downloads and reports. Colours are in `themes.js` |
| `views/` | Page, admin and email templates (EJS) |
| `public/` | Styles, scripts and fonts |
| `samples/` | Files behind the sample tools |
| `test/` | Pack, payment, download, access and page tests, run against a stand-in for Razorpay |

Run the tests with `npm test`. Every payment route ends in `markPaid()` in `src/services/orders.js`, which is safe to call more than once.
