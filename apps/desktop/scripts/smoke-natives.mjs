// Run by smoke.mjs with the Node runtime inside the package, from the packaged server's folder.
// It loads each compiled module the way the server would, uses it once, and prints what happened as JSON.
// It reads and writes nothing outside memory.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Modules are looked up from the packaged server's folder, not from where this script is kept.
const fromServer = createRequire(join(process.env.PACE_SERVER_DIR || process.cwd(), 'main.mjs'));
const result = { node: process.version };

const attempt = async (name, run) => {
  try {
    await run();
    result[name] = 'ok';
  } catch (error) {
    result[name] = String(error && error.message ? error.message : error).slice(0, 300);
  }
};

(async () => {
  await attempt('sqlite', () => {
    const Database = fromServer('better-sqlite3');
    const db = new Database(':memory:');
    db.exec('create table t (n integer)');
    db.prepare('insert into t values (?)').run(41);
    if (db.prepare('select n + 1 as n from t').get().n !== 42) throw new Error('wrong answer');
    db.close();
  });
  await attempt('sharp', async () => {
    const sharp = fromServer('sharp');
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 30, g: 90, b: 200 } } }).png().toBuffer();
    const meta = await sharp(await sharp(png).resize(4, 4).jpeg().toBuffer()).metadata();
    if (meta.format !== 'jpeg' || meta.width !== 4) throw new Error(`unexpected result: ${meta.format} ${meta.width}`);
  });
  await attempt('fsrs', () => {
    const binding = fromServer('@open-spaced-repetition/binding');
    for (const name of ['computeParameters', 'FSRSBindingItem', 'FSRSBindingReview']) if (typeof binding[name] !== 'function') throw new Error(`${name} is missing`);
  });
  await attempt('strokes', () => {
    const chinese = dirname(fromServer.resolve('hanzi-writer-data/package.json'));
    const japanese = dirname(fromServer.resolve('@k1low/hanzi-writer-data-jp/package.json'));
    if (!existsSync(join(chinese, 'ARPHICPL.TXT'))) throw new Error('the Chinese data has no license file');
    if (!existsSync(join(japanese, 'licenses'))) throw new Error('the Japanese data has no licenses folder');
    if (!existsSync(join(chinese, '水.json'))) throw new Error('a common character is missing from the Chinese data');
  });
  await attempt('pdf', async () => {
    // A one-page PDF made here, read the way the server reads a learner's file: text only, nothing drawn.
    const stream = 'BT /F1 12 Tf 72 720 Td (PACE reads this page) Tj ET';
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    let file = '%PDF-1.4\n';
    const offsets = [];
    objects.forEach((body, i) => {
      offsets.push(file.length);
      file += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = file.length;
    file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    // Read the way the server does it: by the file beside it, in a process of its own.
    const child = spawnSync(process.execPath, [join(dirname(fromServer.resolve('./main.mjs')), 'pdfChild.mjs'), '--pace-read-pdf', '20000', '5', '1000', String(2 ** 30)], { input: Buffer.from(file, 'latin1'), windowsHide: true });
    const text = child.stdout.toString('utf8');
    if (!text.includes('PACE reads this page')) throw new Error(`the page's text was not read: ${text.slice(0, 80)}`);
  });
  process.stdout.write(JSON.stringify(result));
})();
