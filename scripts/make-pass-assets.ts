import { mkdirSync, readFileSync } from 'node:fs';
import sharp from 'sharp';

/** Pass images from the ProBaller logo and app icon, at the sizes Apple Wallet asks for. */
mkdirSync('assets/pass', { recursive: true });
for (const [suffix, k] of [
  ['', 1],
  ['@2x', 2],
  ['@3x', 3],
] as const) {
  await sharp('assets/brand/icon-180.png')
    .resize(29 * k, 29 * k)
    .flatten({ background: '#212121' })
    .png()
    .toFile(`assets/pass/icon${suffix}.png`);
  for (const [tone, file] of [
    ['light', 'logo-white'],
    ['dark', 'logo-dark'],
  ] as const)
    await sharp(readFileSync(`public/brand/${file}.svg`), { density: 72 * 4 })
      .resize({ width: 150 * k })
      .png()
      .toFile(`assets/pass/logo-${tone}${suffix}.png`);
}
console.log('Wrote pass images');
