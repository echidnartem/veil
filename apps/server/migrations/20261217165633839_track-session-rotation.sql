-- Up Migration
ALTER TABLE veil.sessions
  ADD COLUMN rotated_from bytea UNIQUE CHECK (octet_length(rotated_from) = 32);

-- Down Migration
ALTER TABLE veil.sessions DROP COLUMN rotated_from;
