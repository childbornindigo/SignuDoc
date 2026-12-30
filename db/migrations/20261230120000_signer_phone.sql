ALTER TABLE signers ADD COLUMN IF NOT EXISTS phone text;

-- A row given to another person must not keep the last person's number.
CREATE OR REPLACE FUNCTION clear_signer_phone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.phone := NULL;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS signers_clear_phone ON signers;
CREATE TRIGGER signers_clear_phone BEFORE UPDATE OF name ON signers
  FOR EACH ROW WHEN (NEW.name IS DISTINCT FROM OLD.name)
  EXECUTE FUNCTION clear_signer_phone();
