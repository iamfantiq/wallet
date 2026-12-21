import { redirect } from 'next/navigation';
import { env } from '@/config/env';

export const dynamic = 'force-dynamic';
export default function Home() {
  redirect(`/${env().DEFAULT_LOCALE}/cards`);
}
