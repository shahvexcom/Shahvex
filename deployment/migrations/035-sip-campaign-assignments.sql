BEGIN;

-- Populate only from verified runtime reservations and end-to-end dialer route evidence.
CREATE TABLE IF NOT EXISTS sip_verified_campaign_routes (
  agent_id text NOT NULL REFERENCES agents(id),
  campaign_id text NOT NULL REFERENCES campaign_definitions(id),
  connection_id text NOT NULL REFERENCES voip_connections(id),
  destination text NOT NULL,
  remote_agent text NOT NULL,
  reservation text NOT NULL,
  evidence text NOT NULL CHECK (length(trim(evidence)) > 0),
  verified_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  assignment_locked boolean NOT NULL DEFAULT false,
  PRIMARY KEY (agent_id, campaign_id)
);
CREATE INDEX IF NOT EXISTS sip_verified_campaign_routes_campaign
  ON sip_verified_campaign_routes(campaign_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS sip_campaign_call_leases (
  agent_id text PRIMARY KEY REFERENCES agents(id),
  call_id text NOT NULL UNIQUE,
  acquired_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sip_agent_route_requests (
  agent_id text PRIMARY KEY REFERENCES agents(id),
  owner_id text NOT NULL REFERENCES agents(id),
  connection_id text NOT NULL REFERENCES voip_connections(id),
  campaign_id text REFERENCES campaign_definitions(id),
  destination text NOT NULL,
  remote_agent text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
