import fs from 'node:fs/promises';
import path from 'node:path';
import ejs from 'ejs';
import nodemailer from 'nodemailer';
import { config, paths, ROOT } from './config.js';
import { db } from './db.js';
import { settings } from './settings.js';
import { BOXES, themeOf } from './themes.js';
import { now, money, date, nudge, plural, tone } from './util.js';

export const smtpReady = () => Boolean(config.smtp.host && config.smtp.from);

let transport;
const getTransport = () =>
  (transport ||= nodemailer.createTransport({
    host: config.smtp.host, port: config.smtp.port, secure: config.smtp.secure,
    auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
    connectionTimeout: 15_000, socketTimeout: 30_000,
  }));

/** What every template can use. "t" holds the store's colours, because emails cannot read a stylesheet. */
const helpers = { money, date, nudge, plural, hex: (p) => BOXES[Number(tone(p).slice(1))] };

const log = (recipient, subject, status, error = '') =>
  db.insert('email_log', { recipient, subject, status, error: String(error).slice(0, 500), created_at: now() });

/**
 * Sends an email and records the outcome. It never throws, because a mail problem must not
 * undo a paid order. Without SMTP settings the message is written to the outbox folder.
 */
export async function sendMail(to, subject, template, data = {}) {
  try {
    const store = settings();
    const html = await ejs.renderFile(path.join(ROOT, 'views/email', `${template}.ejs`), {
      ...data, ...helpers, store, subject, t: themeOf(store.theme), baseUrl: config.baseUrl,
    });
    if (!smtpReady()) {
      const name = `${now().replace(/[:.]/g, '-')}-${template}.html`;
      await fs.writeFile(path.join(paths.outbox, name), `<!-- To: ${to} | Subject: ${subject} -->\n${html}`);
      log(to, subject, 'not sent', 'SMTP is not set up. Saved to the outbox folder instead.');
      return false;
    }
    await getTransport().sendMail({
      from: { name: store.store_name, address: config.smtp.from },
      replyTo: data.replyTo || store.support_email || undefined,
      to, subject, html,
    });
    log(to, subject, 'sent');
    return true;
  } catch (err) {
    console.error('Email failed:', err.message);
    try { log(to, subject, 'failed', err.message); } catch { /* database is closing */ }
    return false;
  }
}

export const notifyOwner = (subject, template, data) => {
  const to = settings().notify_email || settings().support_email;
  return to ? sendMail(to, subject, template, data) : Promise.resolve(false);
};
