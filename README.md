# Digital product store

An online store for scripts, Excel automations, business tools and AI skills, with an admin dashboard. "Pegboard" is a placeholder name. Change it in **Admin > Settings**.

**Buyers can** browse and search, use coupons, pay by Razorpay or direct UPI, download straight away, get a GST invoice, leave reviews, and find past orders with or without an account.

**You can** manage products, files, pictures, categories, orders, refunds, customers, coupons, reviews, messages, policy pages, FAQs, tax and store details from `/admin`.

## Run it on your computer

You need [Node.js](https://nodejs.org) 22.13 or newer. There is no separate database to install.

1. Install the packages: `npm install`
2. Create a file called `.env` with:

   ```
   ADMIN_EMAIL=you@example.com
   ADMIN_PASSWORD=choose-a-password
   TEST_PAYMENTS=true
   ```

3. Add the sample products (optional): `npm run seed`
4. Start the store: `npm start`

Open <http://localhost:3000> for the store and <http://localhost:3000/admin> for the dashboard. `TEST_PAYMENTS` adds a payment option that completes an order without moving money. It never works when `NODE_ENV=production`.

## Put it online

The store needs a host that runs Node.js apps, such as Hostinger web or cloud hosting, or a VPS. The entry file is `server.js`, there is no build step, and the app type is Express.

1. Create a folder for the store's data **outside the app folder**, for example `/home/your-user/store-data`. Orders, customers and product files live there. If it sits inside the app folder, a new deploy can erase it.
2. Set the environment variables from [`.env.example`](.env.example) in your hosting panel. Never put real keys in this repository.
3. Deploy, open `/admin`, and work through the "Before you open the store" list.
4. Change the admin password in **Settings**, then remove `ADMIN_PASSWORD` from the environment variables.

Start the live store with an empty data folder. Test orders use up invoice numbers and count in the revenue chart.

Run one copy of the app only. The database is a single file and the sign-in limits are kept in memory.

### Razorpay

1. In the Razorpay dashboard, create API keys and set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`. Use test keys first.
2. Add a webhook to `https://your-domain/webhooks/razorpay` with the events `payment.captured`, `order.paid` and `refund.processed`. Put its secret in `RAZORPAY_WEBHOOK_SECRET`. The webhook completes an order even if the buyer closes the page after paying.
3. Make one test purchase and one refund before you switch to live keys.

### Email

Set the `SMTP_*` values for any mailbox, then use **Settings > Email > Send a test email**. Without them, buyers can still download from the order page, but no emails go out. Copies are saved in the data folder under `outbox`.

### Backups

Stop the app and copy the whole data folder. That is everything: database, product files and pictures.

## Good to know

- **Product files:** upload them in the dashboard. Do not add paid files to this repository. Anyone can read a public repository, including the free samples in `samples/`.
- **Policy pages and FAQs** are drafts. Read and edit them in **Pages and FAQ** before you open.
- **Prices include GST.** Turning GST on changes how the invoice breaks down the total, not what the buyer pays. Confirm your rate and SAC code with your accountant.
- **Refunds** do not create a GST credit note. Make those in your accounting software.
- **Forgot the admin password?** On the server, run `npm run create-admin -- you@example.com "new password"`.

## For developers

| Folder | What is in it |
| --- | --- |
| `src/` | Express app: `routes/` for pages, `services/` for orders, payments, catalogue and reports |
| `views/` | Page, admin and email templates (EJS) |
| `public/` | Styles, scripts and fonts |
| `samples/` | Files behind the sample products |
| `test/` | Payment, download, access and page tests, run against a stand-in for Razorpay |

Run the tests with `npm test`. Every payment route ends in `markPaid()` in `src/services/orders.js`, which is safe to call more than once.
