import { createDeskSale, deskSaleInput } from '@/server/cards/redeem';
import { body, json, needStaff, requestKey, route } from '@/server/http';

export const POST = route(async (req) => {
  const staff = await needStaff();
  return json((await createDeskSale(staff, await body(req, deskSaleInput), requestKey(req))).result);
});
