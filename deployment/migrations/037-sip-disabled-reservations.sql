BEGIN;
CREATE TABLE IF NOT EXISTS sip_disabled_reservations (
  campaign_id text NOT NULL REFERENCES campaign_definitions(id),
  connection_id text NOT NULL REFERENCES voip_connections(id),
  agent_id text NOT NULL REFERENCES agents(id),
  remote_agent text NOT NULL CHECK (remote_agent ~ '^[a-zA-Z0-9_-]{2,20}$'),
  destination text NOT NULL CHECK (destination ~ '^[0-9]{4}$'),
  reservation text NOT NULL CHECK (reservation ~ '^[0-9]{4}$'),
  reserved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (connection_id,agent_id),
  UNIQUE (connection_id,remote_agent),
  UNIQUE (reservation)
);
COMMIT;
