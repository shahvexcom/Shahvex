'use strict';

const publicationSql=`
  SELECT d.connection_id connection,d.external_campaign_id campaign,p.revision,v.source,to_jsonb(v)->>'execution_source' AS "executionSource"
  FROM campaign_definitions d JOIN canonical_calling_publications p ON p.campaign_id=d.id
  JOIN canonical_calling_script_versions v ON v.id=p.revision AND v.campaign_id=d.id
  WHERE d.connection_id=$1 AND d.external_campaign_id=$2 AND d.deleted_at IS NULL AND d.enabled`;

function publicationReader(client) {
  return async (connection,campaign)=>(await client.query(publicationSql,[connection,campaign])).rows[0];
}
module.exports={publicationSql,publicationReader};
