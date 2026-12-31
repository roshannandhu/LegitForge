-- Admin → Agreements (lib/agreements.ts): a client agreement, signed on a secret link.
-- A row is a draft until it is sent. Sending freezes the text and its SHA-256; signing freezes the signature.
-- The triggers hold that even against a direct UPDATE, so a signed agreement can never be edited or removed.
-- require_google: the signer must sign in with Google first (their verified account is kept with the signature);
-- allowed_email: when set, only that Google account may sign.
CREATE TABLE agreements (
  id TEXT PRIMARY KEY,
  token TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'signed', 'void')),
  title TEXT NOT NULL,
  client_name TEXT NOT NULL,
  client_phone TEXT,
  body TEXT NOT NULL,
  body_ml TEXT,
  choice_question TEXT,
  choice_options TEXT,
  require_google INTEGER NOT NULL DEFAULT 1 CHECK (require_google IN (0, 1)),
  allowed_email TEXT,
  issuer_name TEXT,
  issuer_title TEXT,
  issuer_json TEXT,
  body_sha256 TEXT,
  sent_at TEXT,
  viewed_at TEXT,
  signed_at TEXT,
  signer_name TEXT,
  signer_title TEXT,
  signer_phone TEXT,
  signer_choice TEXT,
  signer_google_email TEXT,
  signer_google_name TEXT,
  signer_google_sub TEXT,
  signature_path TEXT,
  signer_ip TEXT,
  signer_ua TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (status = 'draft' OR (token IS NOT NULL AND body_sha256 IS NOT NULL AND sent_at IS NOT NULL AND issuer_name IS NOT NULL)),
  CHECK (status <> 'signed' OR (signer_name IS NOT NULL AND signature_path IS NOT NULL AND signed_at IS NOT NULL)),
  CHECK (status <> 'signed' OR require_google = 0 OR (signer_google_email IS NOT NULL AND signer_google_sub IS NOT NULL))
);

CREATE TRIGGER agreements_frozen_text BEFORE UPDATE OF token, title, client_name, client_phone, body, body_ml, choice_question, choice_options, require_google, allowed_email, issuer_name, issuer_title, issuer_json, body_sha256, sent_at ON agreements
WHEN OLD.status <> 'draft'
BEGIN
  SELECT RAISE(ABORT, 'A sent agreement cannot be changed');
END;

CREATE TRIGGER agreements_frozen_signature BEFORE UPDATE OF status, signed_at, signer_name, signer_title, signer_phone, signer_choice, signer_google_email, signer_google_name, signer_google_sub, signature_path, signer_ip, signer_ua ON agreements
WHEN OLD.status IN ('signed', 'void')
BEGIN
  SELECT RAISE(ABORT, 'A signed or void agreement cannot be changed');
END;

CREATE TRIGGER agreements_keep BEFORE DELETE ON agreements
WHEN OLD.status IN ('sent', 'signed')
BEGIN
  SELECT RAISE(ABORT, 'A sent or signed agreement cannot be deleted');
END;
