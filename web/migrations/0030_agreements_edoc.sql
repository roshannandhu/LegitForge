-- Admin → Agreements, e-document additions (1 Jan 2027, lib/agreements.ts):
-- signature_image: a photo of the signer's paper signature or seal (a small JPEG/PNG data URL), instead of a drawn one;
--   signature_path is then the empty string (0028's CHECK wants it NOT NULL on a signed row).
-- signer_place: the city, region and country Cloudflare worked out from the signer's IP address, kept with the signature.
-- issuer_seal: our own seal or signature image, frozen with the text when the agreement is sent.
-- pay_amount, pay_upi: a payment request shown on the signed copy. It is not part of the agreement, so it is never
--   frozen: an admin sets, changes or clears it at any time.
ALTER TABLE agreements ADD COLUMN signature_image TEXT;
ALTER TABLE agreements ADD COLUMN signer_place TEXT;
ALTER TABLE agreements ADD COLUMN issuer_seal TEXT;
ALTER TABLE agreements ADD COLUMN pay_amount INTEGER CHECK (pay_amount IS NULL OR pay_amount > 0);
ALTER TABLE agreements ADD COLUMN pay_upi TEXT;

DROP TRIGGER agreements_frozen_text;

CREATE TRIGGER agreements_frozen_text BEFORE UPDATE OF token, title, client_name, client_phone, body, body_ml, choice_question, choice_options, require_google, allowed_email, issuer_name, issuer_title, issuer_json, body_sha256, sent_at, issuer_seal ON agreements
WHEN OLD.status <> 'draft'
BEGIN
  SELECT RAISE(ABORT, 'A sent agreement cannot be changed');
END;

DROP TRIGGER agreements_frozen_signature;

CREATE TRIGGER agreements_frozen_signature BEFORE UPDATE OF status, signed_at, signer_name, signer_title, signer_phone, signer_choice, signer_google_email, signer_google_name, signer_google_sub, signature_path, signer_ip, signer_ua, signature_image, signer_place ON agreements
WHEN OLD.status = 'signed' OR (OLD.status = 'void' AND (NEW.status <> 'sent' OR NEW.signed_at IS NOT NULL OR NEW.signer_name IS NOT NULL OR NEW.signature_path IS NOT NULL OR NEW.signer_google_email IS NOT NULL OR NEW.signature_image IS NOT NULL))
BEGIN
  SELECT RAISE(ABORT, 'A signed or void agreement cannot be changed');
END;
