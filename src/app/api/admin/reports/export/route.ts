import { exportOperations } from '@/server/cards/queries';
import { needStaff, PRIVATE_HEADERS, route } from '@/server/http';

export const GET = route(async () => {
  const csv = await exportOperations(await needStaff());
  return new Response(csv, {
    headers: {
      ...PRIVATE_HEADERS,
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="card-operations.csv"',
    },
  });
});
