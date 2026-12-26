// Optional offline integration with the installed DSH plugin. Node.js 24+.
// No server, auth, user config or persistence services are started.
import { existsSync } from 'node:fs';
import { open, unlink } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

const packageName = '@deepseek-ai/dsh-deepseek-chat-import';
const require = createRequire(import.meta.url);

function findPlugin() {
  if (process.env.DSH_IMPORT_DIR) return resolve(process.env.DSH_IMPORT_DIR);
  try {
    return resolve(require.resolve(packageName + '/package.json'), '..');
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
  }
  const roots = [resolve(process.execPath, '../../lib/node_modules')];
  if (process.env.APPDATA) roots.push(join(process.env.APPDATA, 'npm/node_modules'));
  for (const root of roots) {
    const dir = join(root, '@deepseek-ai/dsh/node_modules', packageName);
    if (existsSync(join(dir, 'lib/index.js'))) return dir;
  }
}

export const pluginDir = findPlugin();
export const pluginVersion = pluginDir && require(join(pluginDir, 'package.json')).version;

async function loadImporter() {
  // The bundled entry point does not expose its internal archive importer.
  // Export the unmodified function in this process only, then remove the hook.
  const entry = pathToFileURL(join(pluginDir, 'lib/index.js')).href + '?offline-test';
  const hook = registerHooks({
    load(url, context, next) {
      const result = next(url, context);
      if (url !== entry) return result;
      return { ...result, source: result.source + '\nexport { importDeepseekChatExport };\n' };
    },
  });
  try {
    return (await import(entry)).importDeepseekChatExport;
  } finally {
    hook.deregister();
  }
}

export async function importOffline(bytes) {
  const run = await loadImporter();
  const sessions = [];
  const attached = [];
  const fakeServices = {
    workspaceRegistered: id => id === 'fixtures',
    createId: randomUUID,
    warn() {},
    sessionData: {
      create(header, { seed }) {
        sessions.push({ header, seed });
        return header;
      },
    },
    agents: { createFromData: () => ({ dispose() {} }) },
  };
  const workspace = {
    path: import.meta.dirname,
    id: 'fixtures',
    attachSession: id => attached.push(id),
  };
  // yauzl needs a seekable descriptor. Only synthesized bytes go to disk.
  const path = join(import.meta.dirname, '.fixture-' + randomUUID() + '.zip');
  const file = await open(path, 'wx+');
  try {
    await file.writeFile(bytes);
    const result = await run(fakeServices, {
      archiveFd: file.fd,
      limits: { maxSessions: 1000, maxEntryBytes: 256 * 1024 ** 2, maxTitleBytes: 1024 },
      workspace,
      onProgress() {},
    }, new AbortController().signal);
    return { result, sessions, attached };
  } finally {
    await file.close();
    await unlink(path);
  }
}
