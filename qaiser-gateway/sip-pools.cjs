'use strict';

const office = require('./office/inventory.json');
const qaiserConnection = '18c899af-be4c-451e-bf31-ade688788dba';
const pools = Object.freeze({
  "diagnostic-sip": { destination: "9030", slots: 1, first: 9030, control: 19461, media: 19460 },
  'qaiser-sip': { destination: '9030', slots: 5, first: 9030, control: 19061, media: 19060 },
  'office-sip': { destination: '9040', slots: 10, first: 9040, control: 19161, media: 19160 },
});

const expandedQaiserPool=Object.freeze({
  ...pools['qaiser-sip'], slots:15, legacySlots:5,
  extraRange:{first:9050,last:9059},
});

const expandedOfficePool = Object.freeze({
  ...pools['office-sip'], slots: 110, legacySlots: 10,
  extraRange: {first: 9100, last: 9199},
});

function sipPool(connection, expanded=false){
  return connection==='office-sip'&&expanded ? expandedOfficePool
    : connection==='qaiser-sip'&&expanded ? expandedQaiserPool
    : Object.hasOwn(pools,connection) ? pools[connection] : undefined;
}

function eligibleReservation(pool, row, dynamic = false) {
  const slot = Number(row.reservation);
  return /^[0-9]{4}$/.test(row.reservation) &&
    ((slot>=pool.first && slot<pool.first+(pool.legacySlots??pool.slots)) ||
      (dynamic && pool.extraRange && slot>=pool.extraRange.first && slot<=pool.extraRange.last)) &&
    (dynamic ? /^[A-Za-z0-9_-]{2,20}$/.test(row.remote) : pool === pools['office-sip']
      ? office.agents.some(agent => agent.id === row.id && agent.remote === row.remote && agent.reservation === row.reservation)
      : row.id === `qaiser-sip-${2026 + slot - pool.first}` && row.remote === String(2026 + slot - pool.first));
}

module.exports = { pools, sipPool, eligibleReservation, qaiserConnection };
