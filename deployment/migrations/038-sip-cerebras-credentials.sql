BEGIN;
CREATE TABLE IF NOT EXISTS sip_cerebras_keys (
  id text PRIMARY KEY,
  label text NOT NULL,
  secret_ciphertext text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sip_cerebras_key_assignments (
  connection_id text NOT NULL REFERENCES voip_connections(id),
  runtime_agent_id text NOT NULL,
  key_id text NOT NULL REFERENCES sip_cerebras_keys(id) ON DELETE RESTRICT,
  priority integer NOT NULL CHECK (priority BETWEEN 1 AND 10),
  assigned_by text NOT NULL,
  PRIMARY KEY(connection_id,runtime_agent_id,key_id),
  UNIQUE(connection_id,runtime_agent_id,priority)
);
COMMIT;
