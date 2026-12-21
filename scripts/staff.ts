import { parseArgs } from 'node:util';
import { env } from '@/config/env';
import { GRANTABLE } from '@/server/auth/permissions';
import { closePool, many, transaction } from '@/server/db';

const USAGE = `Usage:
  npm run staff -- list
  npm run staff -- add --email <email> --name <name> --role reception|manager [--grant cards.adjust,cards.batch]
  npm run staff -- disable --email <email>
Grants (managers only): ${[...GRANTABLE].join(', ')}`;

/** Staff accounts for the desk. Running "add" again changes the role and grants. Changes end open sessions. */
async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      email: { type: 'string' },
      name: { type: 'string' },
      role: { type: 'string' },
      grant: { type: 'string', default: '' },
    },
  });
  const email = values.email?.trim().toLowerCase();
  const command = positionals[0];
  if (command === 'list') {
    await transaction(async (tx) => {
      for (const s of await many<Record<string, unknown>>(
        tx,
        'select email, name, role, extra_permissions, disabled_at from cards.staff order by email',
      ))
        console.log(JSON.stringify(s));
    });
    return;
  }
  const grants = values.grant.split(',').filter(Boolean);
  const valid =
    command === 'disable' ||
    (command === 'add' &&
      values.name &&
      ['reception', 'manager'].includes(values.role ?? '') &&
      grants.every((g) => GRANTABLE.has(g)) &&
      (values.role === 'manager' || !grants.length));
  if (!email || !/^[^\s@]+@[^\s@]+$/.test(email) || !valid) throw new Error(USAGE);
  await transaction(async (tx) => {
    const r =
      command === 'add'
        ? await tx.query<{ id: string }>(
            `insert into cards.staff (email, name, role, extra_permissions, venue_ids) values ($1,$2,$3,$4,array[$5])
             on conflict (email) do update set name = excluded.name, role = excluded.role,
               extra_permissions = excluded.extra_permissions, venue_ids = excluded.venue_ids, disabled_at = null returning id`,
            [email, values.name, values.role, grants, env().ARENA_VENUE_ID],
          )
        : await tx.query<{ id: string }>('update cards.staff set disabled_at = now() where email = $1 returning id', [
            email,
          ]);
    if (!r.rows[0]) throw new Error('No staff account with that email');
    await tx.query('update cards.sessions set revoked_at = now() where staff_id = $1 and revoked_at is null', [
      r.rows[0].id,
    ]);
    await tx.query(
      `insert into cards.audit_log (actor_kind, actor_id, action, details) values ('system', 'cli', $1, $2)`,
      [`staff.${command}`, JSON.stringify({ staffId: r.rows[0].id, role: values.role, grants })],
    );
  });
  console.log(command === 'add' ? 'Saved.' : 'Disabled.');
}
main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(closePool);
