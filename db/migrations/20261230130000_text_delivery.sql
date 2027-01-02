-- envelopes.delivery 'text': each signer gets their link by text when it is
-- their turn, and the signed copy by text. Nothing is emailed to signers.
ALTER TABLE envelopes DROP CONSTRAINT IF EXISTS envelopes_delivery_check;
ALTER TABLE envelopes ADD CONSTRAINT envelopes_delivery_check
  CHECK (delivery IN ('email', 'embedded', 'text'));
-- When the signer's signing link was last texted, so a second press sends nothing.
ALTER TABLE signers ADD COLUMN IF NOT EXISTS texted_at bigint;
