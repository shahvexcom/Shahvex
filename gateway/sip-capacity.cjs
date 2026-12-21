'use strict';
const fs=require('node:fs'),path=require('node:path');
function savedCapacity(file=path.resolve('.data/pc-ai/.env.pc-ai')){
 const matches=[...fs.readFileSync(file,'utf8').matchAll(/^SHAHVEX_PC_AI_MAX_SESSIONS=(\d+)\s*$/gm)];
 const limit=Number(matches[0]?.[1]);
 if(matches.length!==1||!Number.isInteger(limit)||limit<1||limit>300)throw Error('Invalid saved capacity');
 return limit;
}
module.exports={savedCapacity};
