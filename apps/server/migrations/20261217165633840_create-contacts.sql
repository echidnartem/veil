-- Up Migration
CREATE TABLE veil.contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id uuid NOT NULL REFERENCES veil.users(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES veil.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (sender_id <> recipient_id)
);

-- A request in either direction reserves the pair until rejection or removal.
CREATE UNIQUE INDEX contacts_pair ON veil.contacts (
  LEAST(sender_id, recipient_id), GREATEST(sender_id, recipient_id)
);
CREATE INDEX contacts_by_sender ON veil.contacts (sender_id, status);
CREATE INDEX contacts_by_recipient ON veil.contacts (recipient_id, status);

-- Down Migration
DROP TABLE veil.contacts;
