import { mkdirSync } from 'node:fs';
import sharp from 'sharp';

/**
 * PLACEHOLDER artwork: a neutral ball mark and a plain wordmark. Replace assets/pass/*.png with the
 * official ProBaller files at the same sizes before any real pass is issued.
 */
mkdirSync('assets/pass', { recursive: true });
const ball = (stroke: string, fill: string) => `
  <circle cx="50" cy="50" r="40" fill="${fill}"/>
  <g fill="none" stroke="${stroke}" stroke-width="5"><circle cx="50" cy="50" r="40"/><path d="M50 10v80M10 50h80M21 22c18 16 18 40 0 56M79 22c-18 16-18 40 0 56"/></g>`;
for (const [suffix, k] of [
  ['', 1],
  ['@2x', 2],
  ['@3x', 3],
] as const) {
  await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${29 * k}" height="${29 * k}"><rect width="100" height="100" fill="#0d0d0f"/>${ball('#0d0d0f', '#f26a1b')}</svg>`,
    ),
  )
    .png()
    .toFile(`assets/pass/icon${suffix}.png`);
  for (const [tone, ink] of [
    ['light', '#ffffff'],
    ['dark', '#15161a'],
  ] as const)
    await sharp(
      Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 50" width="${160 * k}" height="${50 * k}">
        <text x="0" y="22" font-family="Liberation Sans, Arial, sans-serif" font-weight="700" font-size="19" fill="${ink}">PROBALLER</text>
        <text x="0" y="41" font-family="Liberation Sans, Arial, sans-serif" font-weight="700" font-size="19" fill="${ink}">ARENA</text></svg>`),
    )
      .png()
      .toFile(`assets/pass/logo-${tone}${suffix}.png`);
}
console.log('Wrote placeholder pass images');
