import { brotliCompressSync } from 'node:zlib';
import { readFile, copyFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { rollup } from 'rollup';

function describe(chunk) {
  return {
    uri: '/' + chunk.fileName,
    entry: chunk.isEntry,
    bytes: Buffer.byteLength(chunk.code),
    brotli: brotliCompressSync(chunk.code).byteLength,
    dependencies: chunk.imports.map(name => '/' + name),
    lazy: chunk.dynamicImports.map(name => '/' + name),
    modules: Object.entries(chunk.modules).filter(([, entry]) => entry.renderedLength)
      .map(([path]) => relative(process.cwd(), path)).sort(),
  };
}

async function deliver(mode, root, skeleton) {
  const folder = join(root, mode);
  const app = await rollup({ input: 'web/main.js' });
  const worker = await rollup({ input: 'web/lineage-worker.js' });
  try {
    const script = await app.write({
      dir: folder,
      format: 'es',
      entryFileNames: 'assets/app-[hash].js',
      chunkFileNames: 'assets/[name]-[hash].js',
      inlineDynamicImports: mode === 'single',
    });
    const layout = await worker.write({
      file: join(folder, 'assets/lineage-worker.js'),
      format: 'es',
      inlineDynamicImports: true,
    });
    const windows = script.output.filter(part => part.type === 'chunk').map(describe);
    const background = describe({ ...layout.output[0], fileName: 'assets/lineage-worker.js' });
    const entry = windows.find(part => part.entry).uri;
    const manifest = { mode, entry, windows, background };
    await Promise.all([
      writeFile(join(folder, 'index.html'), skeleton.replace('__APP__', entry)),
      copyFile('web/sheet.css', join(folder, 'sheet.css')),
      writeFile(join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n'),
    ]);
    return manifest;
  } finally {
    await app.close();
    await worker.close();
  }
}

export async function assemble(root) {
  await mkdir(root, { recursive: true });
  const shell = await readFile('web/index.html', 'utf8');
  return Object.fromEntries(await Promise.all(['split', 'single'].map(async mode => [
    mode, await deliver(mode, root, shell),
  ])));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const manifests = await assemble(resolve('dist'));
  for (const plan of Object.values(manifests)) {
    console.log(plan.mode, {
      entries: plan.windows.map(({ uri, bytes, brotli }) => ({ uri, bytes, brotli })),
      worker: plan.background.bytes,
    });
  }
}
