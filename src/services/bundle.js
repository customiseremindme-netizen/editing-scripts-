import fs from 'node:fs';
import path from 'node:path';
import yazl from 'yazl';
import { config, paths } from '../config.js';
import { db } from '../db.js';
import { settings } from '../settings.js';
import { now, sha256, token } from '../util.js';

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

/** What a file is called inside a ZIP, and where it comes from. */
async function entry(name, from) {
  const { size, mtime } = await fs.promises.stat(from);
  return { name, from, size, mtime };
}

/**
 * A ZIP as a stream, so nothing is written to disk. Files are stored without compression: most are already
 * compressed, and it lets the browser know the full size, so people see real progress.
 */
async function zipOf(files, note) {
  const zip = new yazl.ZipFile();
  const stream = zip.outputStream;
  const open = new Set();
  stream.on('error', () => {}); // whoever reads the stream handles it
  stream.once('close', () => { for (const file of open) file.destroy(); }); // the download was cancelled half way
  if (note) zip.addBuffer(note.text, note.name, { compress: false, mtime: new Date(Math.max(...files.map((f) => f.mtime))) });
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
  return { size, stream };
}

/**
 * Everything in one order line, with one folder per tool.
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
    for (const f of part.files) files.push(await entry(`${folder}/${unique(taken, safeName(f.original_name))}`, path.join(paths.files, f.stored_name)));
  }
  const tag = `"${sha256(JSON.stringify([String(intro.text), files.map((f) => [f.name, f.size, f.mtime])])).slice(0, 32)}"`;
  return { name: `${root}.zip`, tag, ...await zipOf(files, intro) };
}

/**
 * The whole store: database, tool files and pictures, laid out like the data folder. The database is copied first,
 * because the one in use never stands still.
 */
export async function backup() {
  const copy = path.join(paths.tmp, `backup-${token(9)}.db`);
  db.run('VACUUM INTO ?', copy);
  const files = [await entry('store.db', copy)];
  for (const dir of ['files', 'images']) {
    for (const name of await fs.promises.readdir(paths[dir])) files.push(await entry(`${dir}/${name}`, path.join(paths[dir], name)));
  }
  const zip = await zipOf(files);
  zip.stream.once('close', () => fs.promises.rm(copy, { force: true }));
  return { name: `${safeName(settings().store_name)} backup ${now().slice(0, 10)}.zip`, ...zip };
}
