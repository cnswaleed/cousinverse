import fs from 'node:fs';
import path from 'node:path';

const KEEP_BYTES = 24 * 1024 * 1024;

/** Files on this machine. */
export function diskFiles(dataDir) {
  const at = (name) => path.join(dataDir, name);
  return {
    async save(name, data) {
      fs.mkdirSync(path.dirname(at(name)), { recursive: true });
      await fs.promises.writeFile(at(name), data);
    },
    load: (name) => fs.promises.readFile(at(name)).catch((error) => (error.code === 'ENOENT' ? null : Promise.reject(error))),
    remove: (name) => fs.promises.rm(at(name), { force: true }),
  };
}

/** Recent files stay in memory, so a talk can be played the moment it ends, before its upload is done. */
export function cachedFiles(store, log = console) {
  const _memory = new Map();
  let _bytes = 0;
  const forget = (name) => {
    _bytes -= _memory.get(name)?.length ?? 0;
    _memory.delete(name);
  };
  const remember = (name, data) => {
    forget(name);
    _memory.set(name, data);
    _bytes += data.length;
    for (const _name of _memory.keys()) {
      if (_bytes <= KEEP_BYTES || _name === name) break;
      forget(_name);
    }
  };
  return {
    save(name, data, type) {
      remember(name, data);
      return store.save(name, data, type);
    },
    async load(name) {
      const _known = _memory.get(name);
      if (_known) return _known;
      const _data = await store.load(name);
      if (_data) remember(name, _data);
      return _data;
    },
    async remove(name) {
      forget(name);
      await store.remove(name).catch((error) => log.warn(`[files] ${name}: ${error.message}`));
    },
  };
}
