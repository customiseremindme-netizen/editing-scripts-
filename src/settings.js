import { db } from './db.js';
import { DEFAULT_THEME } from './themes.js';

export const defaults = {
  store_name: 'Packful',
  tagline: 'Scripts, workbooks and skills, packed together',
  theme: DEFAULT_THEME,
  hero_title: '',
  hero_text: '',
  announcement: '',
  support_email: '',
  support_phone: '',
  whatsapp: '',
  address: '',
  instagram: '',
  youtube: '',
  linkedin: '',

  // Payments
  upi_enabled: '0',
  upi_id: '',
  upi_name: '',

  // Tax. Prices always include GST; turning it on only changes how the invoice breaks it down.
  gst_enabled: '0',
  gstin: '',
  gst_rate: '18',
  sac_code: '',
  seller_state: '',
  legal_name: '',
  invoice_prefix: 'INV',

  // Delivery
  download_limit: '10',
  download_days: '0',

  notify_email: '',
};

let cached = null, seen = 0;

export function settings() {
  // This number changes when another copy of the app has written to the database.
  const { data_version: version } = db.get('PRAGMA data_version');
  if (!cached || version !== seen) {
    cached = { ...defaults };
    for (const { key, value } of db.all('SELECT key, value FROM settings')) cached[key] = value;
    seen = version;
  }
  return cached;
}

export const forgetSettings = () => { cached = null; };

export function saveSettings(values) {
  db.tx(() => {
    for (const [key, value] of Object.entries(values)) {
      if (!(key in defaults)) continue;
      db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(value));
    }
  });
  forgetSettings();
}

export const STATES = [
  'Andaman and Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh', 'Chhattisgarh',
  'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir',
  'Jharkhand', 'Karnataka', 'Kerala', 'Ladakh', 'Lakshadweep', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya',
  'Mizoram', 'Nagaland', 'Odisha', 'Puducherry', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura',
  'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
];
export const OUTSIDE_INDIA = 'Outside India';
