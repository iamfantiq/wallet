-- Refuses to run once any card exists, so a rollback can never destroy customer value.
-- To retire the feature with live cards, switch it off instead (docs/rollout.md).
do $$ begin
  if exists (select 1 from cards.cards) or exists (select 1 from cards.orders) then
    raise exception 'cards schema holds customer records; disable the feature instead of rolling back';
  end if;
end $$;
drop schema cards cascade;
