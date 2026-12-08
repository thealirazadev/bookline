-- Host emails are now stored trimmed and lowercased, and sign-in matches them
-- without regard to case. Bring existing rows into that form. Two hosts whose
-- emails differ only by case (or surrounding spaces) cannot both be lowercased
-- under the unique index, so those rows are left exactly as they are and
-- reported by host id; sign-in keeps accepting each of them by its exact
-- stored spelling until an operator merges or renames them. Safe to re-run.
DO $$
DECLARE
  clash RECORD;
BEGIN
  FOR clash IN
    SELECT string_agg(id, ', ' ORDER BY id) AS host_ids
    FROM "Host"
    GROUP BY lower(btrim(email))
    HAVING count(*) > 1
  LOOP
    RAISE WARNING 'Host emails differ only by case for hosts %; left unchanged',
      clash.host_ids;
  END LOOP;

  UPDATE "Host" AS h
  SET email = lower(btrim(h.email))
  WHERE h.email <> lower(btrim(h.email))
    AND NOT EXISTS (
      SELECT 1
      FROM "Host" AS other
      WHERE other.id <> h.id
        AND lower(btrim(other.email)) = lower(btrim(h.email))
    );
END $$;
