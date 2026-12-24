import fs from 'node:fs';
import path from 'node:path';
import yazl from 'yazl';
import { config, paths } from '../config.js';
import { settings } from '../settings.js';
import { sha256 } from '../util.js';

/** Makes a name that Windows, Mac and Linux all accept as a file or folder. */
const safeName = (s) => String(s).replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 100) || 'Files';

/** Two entries with the same name in one folder would overwrite each other when unzipped. */
function unique(taken, name, { folder = false } = {}) {
  const { name: base, ext } = folder ? { name, ext: '' } : path.parse(name);
  let out = name;
  for (let n = 2; taken.has(out.toLowerCase()); n++) out = `${base} (${n})${ext}`;
  taken.add(out.toLowerCase());
  return out;
}

function readMe(item) {
  const store = settings();
  const rows = item.tools.map((t, i) => [
    `${i + 1}. ${t.title} (version ${t.version})`,
    t.subtitle && `   ${t.subtitle}`,
    t.works_with && `   Works with: ${t.works_with}`,
    t.status === 'published' && `   How to use it: ${config.baseUrl}/tool/${t.slug}`,
  ].filter(Boolean).join('\r\n'));
  return Buffer.from(['\ufeff' + item.title, '', ...rows.flatMap((r) => [r, '']),
    `Lost your files or need the newest versions? ${config.baseUrl}/find-order`,
    `Licence: ${config.baseUrl}/info/licence`, '', store.store_name].join('\r\n'));
}

/**
 * One folder per tool. Files are stored without compression: most are already compressed, and it lets the
 * browser know the full size, so buyers see real progress. Nothing is written to disk.
 * The same files always give the same bytes and the same tag, so a broken download can carry on where it stopped.
 */
export async function bundle(item) {
  const root = safeName(item.title);
  const folders = new Set();
  const own = new Set();
  const intro = item.tools.length > 1 && { name: `${root}/${unique(own, 'Read me first.txt')}`, text: readMe(item) };
  const files = [];
  for (const part of item.parts) {
    if (!part.files.length) continue;
    const inRoot = part.kind === 'pack' || item.kind !== 'pack';
    const folder = inRoot ? root : `${root}/${unique(folders, safeName(part.title), { folder: true })}`;
    const taken = inRoot ? own : new Set();
    for (const f of part.files) {
      const from = path.join(paths.files, f.stored_name);
      const { size, mtime } = await fs.promises.stat(from);
      files.push({ name: `${folder}/${unique(taken, safeName(f.original_name))}`, from, size, mtime });
    }
  }

  const zip = new yazl.ZipFile();
  const stream = zip.outputStream;
  const open = new Set();
  stream.on('error', () => {}); // whoever reads the stream handles it
  stream.once('close', () => { for (const file of open) file.destroy(); }); // the buyer cancelled half way
  if (intro) zip.addBuffer(intro.text, intro.name, { compress: false, mtime: new Date(Math.max(...files.map((f) => f.mtime))) });
  for (const { name, from, size, mtime } of files) {
    zip.addReadStreamLazy(name, { compress: false, size, mtime }, (use) => {
      if (stream.destroyed) return;
      const file = fs.createReadStream(from);
      open.add(file);
      file.once('close', () => open.delete(file));
      use(null, file);
    });
  }
  const size = await new Promise((resolve, reject) => {
    zip.on('error', (err) => { reject(err); stream.destroy(err); });
    zip.end(resolve);
  });
  const tag = `"${sha256(JSON.stringify([String(intro.text), files.map((f) => [f.name, f.size, f.mtime])])).slice(0, 32)}"`;
  return { name: `${root}.zip`, size, stream, tag };
}
