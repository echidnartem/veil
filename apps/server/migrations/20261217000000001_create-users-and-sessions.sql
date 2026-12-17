-- Up Migration
CREATE TABLE veil.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  login text NOT NULL UNIQUE CHECK (char_length(login) BETWEEN 3 AND 32),
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE veil.sessions (
  token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
  user_id uuid NOT NULL REFERENCES veil.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX sessions_by_user ON veil.sessions (user_id);
CREATE INDEX sessions_by_expiry ON veil.sessions (expires_at);

-- Down Migration
DROP TABLE veil.sessions;
DROP TABLE veil.users;
