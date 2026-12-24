// Files for packs and tools arrive in pieces, because many hosts stop any request after a minute or two.
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { config, paths } from '../config.js';
import { UserError } from '../util.js';

const pathOf = (id) => {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new UserError('That upload could not be read.');
  return path.join(paths.tmp, `up-${id}`);
};
const sizeOf = async (file) => (await fs.stat(file).catch(() => null))?.size ?? -1;

/** Clears out uploads that were never saved. */
async function sweep() {
  for (const name of await fs.readdir(paths.tmp)) {
    const file = path.join(paths.tmp, name);
    const info = await fs.stat(file).catch(() => null);
    if (info && info.mtimeMs < Date.now() - 86400_000) await fs.rm(file, { force: true });
  }
}

/** Writes one piece at its own place in the file, so a piece that was cut off can simply be sent again. */
export async function takePiece(id, at, stream) {
  const file = pathOf(id);
  if (!Number.isSafeInteger(at) || at < 0) throw new UserError('That upload could not be read.');
  if (!at) await sweep();
  else if ((await sizeOf(file)) < at) throw Object.assign(new UserError('Part of that file is missing. Save again to send it from the start.', 409), { again: true });
  let end = at;
  const count = async function* (source) {
    for await (const chunk of source) {
      end += chunk.length;
      if (end > config.maxUploadMb * 1024 ** 2) throw new UserError(`That file is too large. The limit is ${config.maxUploadMb} MB.`, 413);
      yield chunk;
    }
  };
  try {
    await pipeline(stream, count, createWriteStream(file, { flags: at ? 'r+' : 'w', start: at }));
  } catch (err) {
    if (err.status === 413) await fs.rm(file, { force: true });
    throw err;
  }
}

/** The uploads a form refers to, in the shape multer gives: { files, images }. */
export async function finishedUploads(text) {
  let sent = {};
  try { sent = JSON.parse(text || '{}') || {}; } catch { throw new UserError('That upload could not be read.'); }
  const read = (list, max) => Promise.all((Array.isArray(list) ? list : []).slice(0, max).map(async ({ id, name, size }) => {
    const file = pathOf(String(id));
    if ((await sizeOf(file)) !== size) throw Object.assign(new UserError(`"${name}" did not arrive in full. Save again to send it once more.`), { again: true });
    return { path: file, originalname: String(name), inPieces: true };
  }));
  return { files: await read(sent.files, 18), images: await read(sent.images, 12) };
}
