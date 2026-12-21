import { redirect } from 'next/navigation';
import type { Permission } from './auth/permissions';
import type { StaffSession } from './auth/sessions';
import { currentStaff } from './http';

/** Pages check for themselves: a layout is not re-run on every navigation. The API checks again. */
export async function desk(l: string, need: Permission): Promise<{ s: StaffSession; allowed: boolean }> {
  const s = await currentStaff();
  if (!s) redirect(`/${l}/admin/login`);
  return { s, allowed: s.permissions.has(need) };
}
