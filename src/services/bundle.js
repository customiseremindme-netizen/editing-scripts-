import path from 'node:path';
import yazl from 'yazl';
import { config, paths } from '../config.js';
import { settings } from '../settings.js';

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
 */
export async function bundle(item) {
  const zip = new yazl.ZipFile();
  const root = safeName(item.title);
  const folders = new Set();
  const own = new Set();
  if (item.tools.length > 1) zip.addBuffer(readMe(item), `${root}/${unique(own, 'Read me first.txt')}`, { compress: false });
  for (const part of item.parts) {
    if (!part.files.length) continue;
    const inRoot = part.kind === 'pack' || item.kind !== 'pack';
    const folder = inRoot ? root : `${root}/${unique(folders, safeName(part.title), { folder: true })}`;
    const taken = inRoot ? own : new Set();
    for (const f of part.files) zip.addFile(path.join(paths.files, f.stored_name), `${folder}/${unique(taken, safeName(f.original_name))}`, { compress: false });
  }
  const stream = zip.outputStream;
  stream.on('error', () => {}); // whoever reads the stream handles it
  const size = await new Promise((resolve, reject) => {
    zip.on('error', (err) => { reject(err); stream.destroy(err); });
    zip.end(resolve);
  });
  return { name: `${root}.zip`, size, stream };
}
