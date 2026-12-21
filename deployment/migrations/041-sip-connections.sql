CREATE TABLE IF NOT EXISTS sip_connection_settings (
 connection_id text PRIMARY KEY REFERENCES voip_connections(id),
 origin text NOT NULL,
 settings jsonb NOT NULL,
 verified_at timestamptz,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS sip_unique_destination ON sip_connection_settings ((settings->>'destination'));
CREATE UNIQUE INDEX IF NOT EXISTS sip_unique_native_route ON sip_verified_campaign_routes(connection_id,remote_agent) WHERE revoked_at IS NULL;
