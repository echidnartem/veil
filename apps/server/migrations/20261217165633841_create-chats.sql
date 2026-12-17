-- Up Migration
CREATE TABLE veil.chats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creator_id uuid NOT NULL REFERENCES veil.users(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES veil.users(id) ON DELETE CASCADE,
  cipher text NOT NULL CHECK (cipher IN ('rc5', 'rc6')),
  mode text NOT NULL,
  padding text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (creator_id <> contact_id),
  CHECK (
    (mode IN ('ecb', 'cbc', 'pcbc') AND padding IS NOT NULL
      AND padding IN ('zeros', 'ansi-x923', 'pkcs7', 'iso10126'))
    OR (mode IN ('cfb', 'ofb', 'ctr', 'random-delta') AND padding IS NULL)
  )
);

CREATE INDEX open_chats_by_creator ON veil.chats (creator_id) WHERE status = 'open';
CREATE INDEX open_chats_by_contact ON veil.chats (contact_id) WHERE status = 'open';

-- Down Migration
DROP TABLE veil.chats;
