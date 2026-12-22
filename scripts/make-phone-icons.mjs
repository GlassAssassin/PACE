// Makes the two icons a phone's home screen needs from the app's own 512-pixel icon:
//   apple-touch-icon.png   180 x 180, on white with no transparency (iOS draws its own rounded corners)
//   icon-maskable-512.png  512 x 512, the mark at 72% on white, so a round or squircle mask cuts none of it off
// Run once, by hand, when the logo changes: `node scripts/make-phone-icons.mjs`. It draws with a
// headless Edge (through Playwright, which the browser tests already use) and adds no dependency.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const pub = (name) => fileURLToPath(new URL(`../apps/web/public/${name}`, import.meta.url));
const source = `data:image/png;base64,${readFileSync(pub('icon-512.png')).toString('base64')}`;

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage();
const draw = (size, scale) =>
  page.evaluate(
    async ([src, s, k]) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = s;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, s, s);
      ctx.imageSmoothingQuality = 'high';
      const side = s * k;
      ctx.drawImage(img, (s - side) / 2, (s - side) / 2, side, side);
      return canvas.toDataURL('image/png').split(',')[1];
    },
    [source, size, scale],
  );
writeFileSync(pub('apple-touch-icon.png'), Buffer.from(await draw(180, 1), 'base64'));
writeFileSync(pub('icon-maskable-512.png'), Buffer.from(await draw(512, 0.72), 'base64'));
await browser.close();
console.log('Wrote apple-touch-icon.png and icon-maskable-512.png');
