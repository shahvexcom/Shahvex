'use strict';

const selectRoute = (publication=false)=>`
 SELECT r.agent_id, r.destination, r.remote_agent, r.reservation, r.connection_id, r.evidence,
        d.id campaign_id, d.external_campaign_id, d.owner_id, d.name campaign_name, r.assignment_locked
        ${publication?",d.script,d.settings,d.transfer_in_group,d.intake_state":""}
 FROM sip_verified_campaign_routes r
 JOIN campaign_definitions d ON d.id=r.campaign_id AND d.connection_id=r.connection_id AND d.deleted_at IS NULL
 JOIN voip_connections v ON v.id=d.connection_id AND v.owner_id=d.owner_id AND v.enabled AND v.deleted_at IS NULL
`;

const routeLookup=selectRoute();
const routeLookupWithPublication=selectRoute(true);

async function withAssignmentLock(database, operation, opening) {
  const tx = await database.connect();
  try {
    const initial = await tx.query(opening || 'BEGIN');
    const result = await operation(tx, initial);
    await tx.query('COMMIT');
    return result;
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}

async function routesForAssignment(database, owner, agentIds) {
  const { rows } = await database.query(`
    ${routeLookup}
    WHERE d.owner_id=$1 AND r.agent_id=ANY($2::text[]) AND r.revoked_at IS NULL
  `, [owner, agentIds]);
  return rows;
}

async function sipIdentities(database, agentIds) {
  const {rows}=await database.query(
    `SELECT agent_id FROM sip_verified_campaign_routes WHERE agent_id=ANY($1::text[])
     UNION SELECT agent_id FROM sip_agent_route_requests WHERE agent_id=ANY($1::text[])`, [agentIds]);
  return new Set(rows.map(row=>row.agent_id));
}

async function changeSipAssignment(tx, { agentId, owner, campaign, remove, routes, expected }) {
  const existing = await tx.query(
    'SELECT owner_id,campaign_id FROM campaign_agent_assignments WHERE agent_id=$1 FOR UPDATE', [agentId]);
  const assignment = existing.rows[0];
  if (assignment && assignment.owner_id !== owner) throw Error('Agent belongs to another account.');
  if (expected !== undefined && (assignment?.campaign_id ?? null) !== expected)
    throw Error('Agent assignment changed. Reopen the campaign.');
  if (remove && assignment?.campaign_id !== campaign.id) throw Error('Agent assignment changed. Reopen the campaign.');
  if (await tx.query('SELECT 1 FROM sip_verified_campaign_routes WHERE agent_id=$1 AND assignment_locked LIMIT 1',
    [agentId]).then(result=>result.rowCount))
    throw Error('This SIP assignment is locked for a controlled pilot.');
  if (!remove && !routes.some(route => route.campaign_id === campaign.id && route.connection_id === campaign.connection_id))
    throw Error('The selected campaign has no verified SIP route for this agent.');
  const busy = await tx.query(`
    SELECT 1 FROM sip_campaign_call_leases WHERE agent_id=$1
    UNION ALL SELECT 1 FROM agent_calls WHERE agent_id=$1 AND status IN ('INITIATED','RINGING','ANSWERED')
    UNION ALL SELECT 1 FROM ai_agent_runtime_states WHERE agent_id=$1 AND call_id IS NOT NULL
    UNION ALL SELECT 1 FROM vicidial_pool_agents WHERE agent_id=$1 AND ready LIMIT 1
  `, [agentId]);
  if (busy.rowCount) throw Error('Finish the active call and pause legacy intake before changing this SIP assignment.');
  if (remove) {
    await tx.query('DELETE FROM campaign_agent_assignments WHERE agent_id=$1 AND owner_id=$2', [agentId, owner]);
    await tx.query("UPDATE voip_agent_assignments SET campaign_id='',updated_at=NOW() WHERE agent_id=$1 AND owner_id=$2", [agentId, owner]);
    return;
  }
  await tx.query(`
    INSERT INTO campaign_agent_assignments (agent_id,owner_id,campaign_id,enabled) VALUES($1,$2,$3,false)
    ON CONFLICT(agent_id) DO UPDATE SET campaign_id=EXCLUDED.campaign_id,enabled=false,updated_at=NOW()
  `, [agentId, owner, campaign.id]);
  await tx.query(`
    INSERT INTO voip_agent_assignments (id,owner_id,agent_id,connection_id,direction,campaign_id)
    VALUES(gen_random_uuid()::text,$1,$2,$3,'OUTBOUND',$4)
    ON CONFLICT(owner_id,agent_id) DO UPDATE SET connection_id=EXCLUDED.connection_id,
      campaign_id=EXCLUDED.campaign_id,updated_at=NOW()
  `, [owner, agentId, campaign.connection_id, campaign.external_campaign_id]);
}

async function currentSipRoutes(database, connection) {
  const { rows } = await database.query(`
    ${routeLookup}
    JOIN campaign_agent_assignments a ON a.agent_id=r.agent_id AND a.campaign_id=d.id AND a.owner_id=d.owner_id
    JOIN voip_agent_assignments b ON b.agent_id=r.agent_id AND b.owner_id=d.owner_id
      AND b.connection_id=d.connection_id AND b.campaign_id=d.external_campaign_id
    WHERE r.connection_id=$1 AND r.revoked_at IS NULL
  `, [connection]);
  return rows;
}

const simpleId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
function literals(sql, values) {
  return sql.replace(/\$(\d+)/g, (_, index) => {
    const value = values[Number(index)-1];
    if (!simpleId(value)) throw Error('Invalid SIP identifier');
    return require('pg').escapeLiteral(value);
  });
}

async function withSipAdmission(database, route, admit) {
  let call;
  try {
    const params = [route.id, route.connection, route.campaign, route.extension, route.remote, route.reservation];
    const lock = 'SELECT id FROM agents WHERE id=$1 AND deleted_at IS NULL FOR UPDATE';
    const lookup = `
        ${routeLookupWithPublication}
        JOIN campaign_agent_assignments a ON a.agent_id=r.agent_id AND a.campaign_id=d.id AND a.owner_id=d.owner_id
        JOIN voip_agent_assignments b ON b.agent_id=r.agent_id AND b.owner_id=d.owner_id
          AND b.connection_id=d.connection_id AND b.campaign_id=d.external_campaign_id
        JOIN agents identity ON identity.id=r.agent_id AND identity.deleted_at IS NULL AND identity.status='APPROVED'
        WHERE r.agent_id=$1 AND r.connection_id=$2 AND d.external_campaign_id=$3
          AND r.destination=$4 AND r.remote_agent=$5 AND r.reservation=$6 AND r.revoked_at IS NULL AND d.enabled
          AND d.intake_state='RUNNING' AND a.enabled AND v.status='CONNECTED'
          AND NOT EXISTS (SELECT 1 FROM sip_verified_campaign_routes other
            WHERE other.connection_id=r.connection_id AND other.remote_agent=r.remote_agent
              AND other.agent_id<>r.agent_id AND other.revoked_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM sip_campaign_call_leases lease WHERE lease.agent_id=r.agent_id)
          AND NOT EXISTS (SELECT 1 FROM vicidial_pool_agents q WHERE q.agent_id=r.agent_id AND q.ready)
          AND NOT EXISTS (SELECT 1 FROM ai_agent_runtime_states s WHERE s.agent_id=r.agent_id AND s.call_id IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM agent_calls c WHERE c.agent_id=r.agent_id AND c.status IN ('INITIATED','RINGING','ANSWERED'))
          FOR SHARE OF d
      `;
    // PostgreSQL simple queries can carry multiple statements in one trip.
    // Keep separate READ COMMITTED snapshots after each lock. Only internal
    // identifiers qualify, all other values stay on the parameterized path.
    const batch = route.capacity && params.every(simpleId);
    const opening = batch ? 'BEGIN ISOLATION LEVEL READ COMMITTED; ' +
      literals(lock, params) + '; ' + literals(lookup, params) : undefined;
    await withAssignmentLock(database, async (tx, initial) => {
      const locked = batch ? initial[1] : await tx.query(lock, [route.id]);
      if (route.capacity && locked.rowCount !== 1) throw Error('Unavailable SIP agent');
      const { rowCount,rows } = batch ? initial[2] : await tx.query(lookup, params);
      if (rowCount !== 1) throw Error('No compatible active SIP campaign assignment.');
      call = await admit(tx,rows?.[0]);
      if(route.capacity){
        // The count must use a fresh READ COMMITTED snapshot *after* lock acquisition.
        // Keep the global lock only for the insert and commit, never script compilation.
        const serialize = "SELECT pg_advisory_xact_lock(hashtext('sip-capacity'))";
        const insert=`INSERT INTO sip_campaign_call_leases(agent_id,call_id)
          SELECT $1,$2 FROM sip_connection_settings
          WHERE connection_id=$3 AND settings->>'destination'=$4 AND verified_at IS NOT NULL
            AND (SELECT count(*) FROM sip_campaign_call_leases)<$5
          FOR SHARE`;
        let lease;
        if (batch && simpleId(call.callId)) {
          const limit = route.capacity();
          if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Invalid capacity');
          const args = [route.id,call.callId,route.connection,route.extension,String(limit)];
          [,lease] = await tx.query(serialize + '; ' + literals(insert, args));
        } else {
          await tx.query(serialize);
          lease = await tx.query(insert,[route.id,call.callId,route.connection,route.extension,route.capacity()]);
        }
        if(lease.rowCount!==1)throw Error('Capacity or verified binding unavailable');
      }else{
        await tx.query('INSERT INTO sip_campaign_call_leases(agent_id,call_id) VALUES($1,$2)', [route.id, call.callId]);
      }
    }, opening);
    const release=call.release.bind(call);
    return {...call,release(){
      const released=release();
      if(released) void database.query('DELETE FROM sip_campaign_call_leases WHERE agent_id=$1 AND call_id=$2',
        [route.id,call.callId]).catch(error=>console.error('SIP lease cleanup failed',error.code));
      return released;
    }};
  } catch (error) {
    call?.release();
    throw error;
  }
}

module.exports = { routesForAssignment, sipIdentities, withAssignmentLock, changeSipAssignment, currentSipRoutes, withSipAdmission };
