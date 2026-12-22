import '@fontsource-variable/sora';
import './globals.css';
import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';

export const metadata: Metadata = { title: 'ProBaller Arena', robots: { index: false } };
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#212121' };

export default async function Root({ children }: { children: React.ReactNode }) {
  const lang = (await headers()).get('x-cards-locale') === 'en' ? 'en' : 'lv';
  return (
    <html lang={lang}>
      <body>{children}</body>
    </html>
  );
}
