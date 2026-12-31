-- Admin → Agreements: a void agreement can be made live again ("Unvoid", the owner's call, 31 Dec 2026).
-- Void is only ever reached from "sent", so a void row has no signature. The one change now allowed on it is
-- void → sent with the signer fields still empty: the same link works again and can be signed as before.
-- A signed row stays frozen exactly as it was.
DROP TRIGGER agreements_frozen_signature;

CREATE TRIGGER agreements_frozen_signature BEFORE UPDATE OF status, signed_at, signer_name, signer_title, signer_phone, signer_choice, signer_google_email, signer_google_name, signer_google_sub, signature_path, signer_ip, signer_ua ON agreements
WHEN OLD.status = 'signed' OR (OLD.status = 'void' AND (NEW.status <> 'sent' OR NEW.signed_at IS NOT NULL OR NEW.signer_name IS NOT NULL OR NEW.signature_path IS NOT NULL OR NEW.signer_google_email IS NOT NULL))
BEGIN
  SELECT RAISE(ABORT, 'A signed or void agreement cannot be changed');
END;
