-- Native user availability is independent of the application enable flag.
CREATE TABLE IF NOT EXISTS office_native_users (
  connection_id text REFERENCES voip_connections(id),
  remote_agent text,
  active boolean NOT NULL,
  native_campaign text,
  block_inactive boolean,
  checked_at timestamptz DEFAULT now(),
  PRIMARY KEY (connection_id, remote_agent)
);
