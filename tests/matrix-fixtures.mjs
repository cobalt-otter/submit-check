import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const project = fileURLToPath(new URL('..', import.meta.url));
export const example = name => join(project, 'examples', name);
export const legacyRules = join(project, 'rules-template.json');

const contentTypes = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
};

const publicFiles = new Set([
  'index.html', 'style.css', 'zip.js', 'rules.js', 'files.js', 'receipt.js', 'ui-strings.js', 'app.js', 'rules-template.json',
]);

export async function serveApp() {
  const received = [];
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    received.push(pathname);
    const name = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (!publicFiles.has(name)) {
      response.writeHead(404).end();
      return;
    }
    try {
      const content = await readFile(join(project, name));
      response.writeHead(200, {
        'Content-Type': contentTypes[extname(name)] + '; charset=utf-8',
        'Cache-Control': 'no-store',
      }).end(content);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    received,
    url: 'http://127.0.0.1:' + server.address().port + '/',
    close: () => new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    }),
  };
}

// Every member is empty and stored. Both lengths and the CRC-32 of each member are zero.
export function storedZip(names) {
  const local = [];
  const central = [];
  let localBytes = 0;
  let centralBytes = 0;
  for (const name of names) {
    const bytes = Buffer.from(name);
    const header = Buffer.alloc(30 + bytes.length);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(33, 12);
    header.writeUInt16LE(bytes.length, 26);
    bytes.copy(header, 30);
    local.push(header);

    const directoryEntry = Buffer.alloc(46 + bytes.length);
    directoryEntry.writeUInt32LE(0x02014b50);
    directoryEntry.writeUInt16LE(20, 4);
    directoryEntry.writeUInt16LE(20, 6);
    directoryEntry.writeUInt16LE(0x0800, 8);
    directoryEntry.writeUInt16LE(33, 14);
    directoryEntry.writeUInt16LE(bytes.length, 28);
    directoryEntry.writeUInt32LE(localBytes, 42);
    bytes.copy(directoryEntry, 46);
    central.push(directoryEntry);

    localBytes += header.length;
    centralBytes += directoryEntry.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(centralBytes, 12);
  end.writeUInt32LE(localBytes, 16);
  return Buffer.concat([...local, ...central, end]);
}

export function manyFilesZip(count) {
  const names = ['report.pdf', 'declaration.pdf'];
  for (let index = names.length; index < count; index++) {
    names.push('sample-' + index + '.txt');
  }
  return storedZip(names);
}
