const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const ts=require("typescript");

function load(file,local={}) {
  const code=ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,
  }}).outputText;
  const module={exports:{}};
  new Function("require","module","exports",code)(name=>local[name]??require(name),module,module.exports);
  return module.exports;
}

const management=load("lib/calling-management.ts",{"./script-length":load("lib/script-length.ts",{"../gateway/script-limit.cjs":require("../gateway/script-limit.cjs")})});
const {prepareCallingRegistration}=load("lib/calling-provisioning.ts",{"./calling-management":management});
const connectionId="11111111-1111-4111-8111-111111111111";
const {connection:officeConnection}=require("../qaiser-gateway/office/inventory.json");
const campaignId="22222222-2222-4222-8222-222222222222";
function candidate(integration="sip-groq") {
  const office=integration==="sip-cerebras";
  const target=office?officeConnection:connectionId;
  const extension=office?"9040":"9030";
  const model=office?"qwen-3.8-27b":"fixture-model";
  const config={name:"Fixture",portrait:"",integration,connectionId:target,campaignId,
    extension,remoteAgent:"2026",model,voice:"lauren",speed:1.1,gainDb:3,
    greeting:"",scriptMode:"inherit",script:"",enabled:true,recording:"off",stt:"parakeet",silenceSeconds:22,interruptionMs:220};
  return {agentId:"fixture",config,route:{integration,connectionId:target,extension,remoteAgent:"2026",verified:true,reservationId:"slot-a"},
    adapter:{integration,available:true,contextBytes:1024,supportedModels:new Set([model])},
    published:{connectionId:target,campaignId,revision:"v1",source:"Keep the disclosure and opt-out instructions."},bindings:[]};
}

test("accepts exactly 200,000 Unicode code points without altering source",()=>{
  const script="  "+"🙂".repeat(199997)+"\n";
  assert.equal(management.scriptSource.parse(script),script);
  assert.equal(management.scriptSource.safeParse(script+"🙂").success,false);
});
test("all integration types use their own verified adapter with pinned source and stable identity",()=>{
  for(const [integration,type] of Object.entries(management.integrations)){
    const input=candidate(integration);
    const result=prepareCallingRegistration(input);
    assert.equal(result.agentId,input.agentId);
    assert.equal(result.provider,type.provider);
    assert.equal(result.scriptRevision,"v1");
    input.published.source="New publication";
    assert.match(result.script,/opt-out/);
  }
});
test("route verification, active calls and context budgets fail closed",()=>{
  const input=candidate();
  assert.throws(()=>prepareCallingRegistration({...input,route:{...input.route,verified:false}}),/Verify/);
  assert.throws(()=>prepareCallingRegistration({...input,bindings:[{agentId:"fixture",route:input.route,active:true}]}),/active call/);
  assert.throws(()=>prepareCallingRegistration({...input,adapter:{...input.adapter,contextBytes:1}}),/budget/);
  assert.throws(()=>prepareCallingRegistration({...input,published:{...input.published,connectionId:"other"}}),/selected dialer/);
});
test("SIP destination may be shared while reservations stay distinct and capacity stays five",()=>{
  const input=candidate();
  const bindings=Array.from({length:5},(_,i)=>({agentId:"another-"+i,active:false,
    route:{...input.route,reservationId:"slot-"+i,remoteAgent:String(2100+i)}}));
  assert.doesNotThrow(()=>prepareCallingRegistration({...input,bindings:bindings.slice(0,4)}));
  assert.throws(()=>prepareCallingRegistration({...input,bindings}),/five/);
  assert.throws(()=>prepareCallingRegistration({...input,bindings:[{...bindings[0],route:{...bindings[0].route,reservationId:"slot-a"}}]}),/already bound/);
});

test("calling management rejects anonymous and cross-origin writes without opening storage",async()=>{
  let admin;
  const api=load("app/api/admin/calling-management/route.ts",{
    "@/lib/calling-management":management,
    "@/lib/canonical-calling-script":{publishCanonicalScript:()=>assert.fail("canonical publication is not enabled")},
    "@/lib/calling-management-schema":{callingManagementSchema:""},
    "@/gateway/dialer-reply-provider.cjs":{dialerReplyProvider:()=> "ollama"},
    "@/lib/database":{db:async()=>assert.fail("unauthorized request reached the database")},
    "@/lib/groq-console":{groqConsoleAdmin:async()=>admin},
    "@/lib/request-origin":{isSameRequestOrigin:req=>req.headers.get("origin")==="https://dashboard.example"},
  });
  const url="https://dashboard.example/api/admin/calling-management";
  assert.equal((await api.GET(new Request(url))).status,403);
  admin={superAdmin:false};
  assert.equal((await api.GET(new Request(url))).status,403);
  admin={id:"admin",superAdmin:true};
  assert.equal((await api.POST(new Request(url,{method:"POST",body:"{}"}))).status,403);
  const tooLarge=new Request(url,{method:"POST",headers:{origin:"https://dashboard.example","content-length":"1100001"},body:"{}"});
  assert.equal((await api.POST(tooLarge)).status,413);
});

test("connection-scoped routes permit identical extensions on other dialers",()=>{
  const input=candidate("audiosocket-groq");
  assert.doesNotThrow(()=>prepareCallingRegistration({...input,bindings:[{
    agentId:"other",active:false,route:{...input.route,connectionId:"another-dialer"},
  }]}));
  assert.throws(()=>prepareCallingRegistration({...input,bindings:[{
    agentId:"other",active:false,route:{...input.route,remoteAgent:"2200",reservationId:"separate"},
  }]}),/already bound/);
});

test("isolated adapter rollback restores an idle old binding after failed activation",async()=>{
  const {replaceCallingBinding}=load("lib/calling-provisioning.ts",{"./calling-management":management});
  const registration=prepareCallingRegistration(candidate());
  const active=new Set(["old"]);
  const adapter={
    async stage(){return "new";},
    async enable(handle){if(handle==="new") throw Error("fixture failure");active.add(handle);},
    async disable(handle){active.delete(handle);},
    async remove(handle){assert.equal(active.has(handle),false);},
  };
  await assert.rejects(()=>replaceCallingBinding({registration,target:adapter,current:{adapter,handle:"old",enabled:true},
    withLease:async (id,operation)=>{assert.equal(id,"fixture");return operation();},commit:async()=>assert.fail("unverified binding committed"),
  }),/fixture failure/);
  assert.deepEqual([...active],["old"]);
});

test("profile API persists all four integration types as pending and rejects a cross-dialer campaign",async()=>{
  const rows=new Map();
  const audit=[];
  const tx={release(){},async query(sql,args=[]){
    if(/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return {rows:[]};
    if(sql.startsWith("SELECT revision,config")) return {rows:rows.has(args[0])?[rows.get(args[0])]:[]};
    if(sql.startsWith("SELECT live_config")) return {rows:[{live_config:{}}]};
    if(sql.startsWith("SELECT 1 FROM campaign_definitions")) return {rowCount:[connectionId,officeConnection].includes(args[2])?1:0};
    if(sql.startsWith("INSERT INTO calling_profiles")){
      rows.set(args[0],{config:JSON.parse(args[7]),revision:args[8]});
      return {rows:[]};
    }
    if(sql.startsWith("INSERT INTO calling_management_audit")) { audit.push(args); return {rows:[]}; }
    assert.fail(sql);
  }};
  const api=load("app/api/admin/calling-management/route.ts",{
    "@/lib/calling-management":management,
    "@/lib/canonical-calling-script":{publishCanonicalScript:()=>assert.fail("canonical publication is not enabled")},
    "@/lib/calling-management-schema":{callingManagementSchema:"fixture-schema"},
    "@/gateway/dialer-reply-provider.cjs":{dialerReplyProvider:()=> "ollama"},
    "@/lib/database":{db:async()=>({query:async()=>({}),connect:async()=>tx})},
    "@/lib/groq-console":{groqConsoleAdmin:async()=>({id:"admin",superAdmin:true})},
    "@/lib/request-origin":{isSameRequestOrigin:()=>true},
  });
  const send=payload=>api.POST(new Request("https://dashboard.example/api/admin/calling-management",{method:"POST",body:JSON.stringify(payload)}));
  for(const integration of Object.keys(management.integrations)){
    const result=await send({action:"profile",profile:candidate(integration).config});
    assert.equal(result.status,200);
    assert.equal((await result.json()).state,"CONFIGURATION_PENDING");
  }
  assert.equal(rows.size,4);
  const [id,previous]=rows.entries().next().value;
  const crossDialer=await send({action:"profile",id,revision:previous.revision,
    profile:{...previous.config,connectionId:"55555555-5555-4555-8555-555555555555"}});
  assert.equal(crossDialer.status,409);
  const stale=await send({action:"profile",id,revision:"66666666-6666-4666-8666-666666666666",profile:previous.config});
  assert.equal(stale.status,409);
  assert.equal(audit.length,4);
});

test("isolated admissions for all four integrations pin the effective revision and reject busy edits",async()=>{
  const provisioning=load("lib/calling-provisioning.ts",{"./calling-management":management});
  const {createCallingRuntime}=load("lib/calling-runtime-candidate.ts",{"./calling-provisioning":provisioning});
  let published={connectionId,campaignId,revision:"v1",source:"Say: First greeting"};
  const respond=Object.fromEntries(Object.keys(management.integrations).map(type=>[type,
    async ({script,utterance})=>type+" "+script.split(": ")[1]+" "+utterance]));
  const runtime=createCallingRuntime({respond,loadPublished:async connectionId=>({...published,connectionId})});
  const fixtures=Object.keys(management.integrations).map((type,index)=>{
    const entry=candidate(type);
    const extension=type.startsWith("sip-")?entry.config.extension:String(3601+index);
    const remoteAgent=String(2400+index);
    return {...entry,agentId:type,config:{...entry.config,extension,remoteAgent},
      route:{...entry.route,extension,remoteAgent,reservationId:"reserved-"+index},published:{...published,connectionId:entry.config.connectionId}};
  });
  for(const entry of fixtures) await runtime.register(entry);
  const admissions=fixtures.map(entry=>({agentId:entry.agentId,connectionId:entry.config.connectionId,campaignId,reservationId:entry.route.reservationId}));
  for(const args of admissions) assert.equal(runtime.status(args.agentId),"READY");
  const calls=await Promise.all(admissions.map(args=>runtime.admit(args)));
  published={...published,revision:"v2",source:"Say: Second greeting"};
  for(const [index,call] of calls.entries()){
    assert.equal(runtime.status(call.agentId),"BUSY");
    await assert.rejects(()=>runtime.register(fixtures[index]),/active call/);
    assert.equal(call.revision,"v1");
    assert.equal(await call.turn("hello"),call.integration+" First greeting hello");
    call.end();
    const next=await runtime.admit(admissions[index]);
    assert.equal(next.revision,"v2");
    assert.equal(await next.turn("hello"),call.integration+" Second greeting hello");
    next.end();
  }
  const entry=fixtures[0];
  await runtime.register({...entry,config:{...entry.config,scriptMode:"override",script:"Say: Individual greeting"}});
  const override=await runtime.admit(admissions[0]);
  assert.equal(await override.turn("hello"),override.integration+" Individual greeting hello");
  override.end();
});

test("campaign 204 on another synchronized dialer cannot target the SIP runtime",()=>{
  const {sipPilot,isVerifiedSipCampaign}=load("lib/verified-sip-campaign.ts");
  const pilot={id:sipPilot.campaignDefinitionId,external_campaign_id:"204",server_url:"https://"+sipPilot.dialerHost+"/"};
  assert.equal(isVerifiedSipCampaign(pilot),true);
  assert.equal(isVerifiedSipCampaign({...pilot,id:"another-canonical-record"}),false);
  assert.equal(isVerifiedSipCampaign({...pilot,server_url:"https://other-dialer.example/"}),false);
  assert.equal(isVerifiedSipCampaign({...pilot,external_campaign_id:"201"}),false);
});

test("canonical publication retains the exact Unicode source and checks dialer identity and revision",async()=>{
  const {publishCanonicalScript,resolveCanonicalPublication}=load("lib/canonical-calling-script.ts",{
    "./script-length":load("lib/script-length.ts",{"../gateway/script-limit.cjs":require("../gateway/script-limit.cjs")}),
    "../gateway/canonical-publication.cjs":require("../gateway/canonical-publication.cjs"),
  });
  const full=" "+"🟠".repeat(199998)+"\n";
  const versions=new Map();
  let active=null;
  const tx={async query(sql,args){
    if(sql.includes("FOR UPDATE")) return {rows:args[0]===connectionId && args[1]==="204" && args[2]==="admin"?[{id:campaignId}]:[]};
    if(sql.startsWith("SELECT revision")) return {rows:active?[{revision:active}]:[]};
    if(sql.startsWith("INSERT INTO canonical_calling_script_versions")) {versions.set(args[0],args[2]);return {rows:[]};}
    if(sql.includes("INSERT INTO canonical_calling_publications")) {active=args[1];return {rows:[]};}
    if(sql.includes("d.connection_id=$1")) return {rows:args[0]===connectionId && args[1]==="204" && active
      ?[{connection:connectionId,campaign:"204",revision:active,source:versions.get(active)}]:[]};
    assert.fail(sql);
  }};
  const input={connection:connectionId,campaign:"204",actor:"admin",expectedRevision:null,source:full};
  const result=await publishCanonicalScript(tx,input);
  assert.equal((await resolveCanonicalPublication(tx,connectionId,"204")).source,full);
  await assert.rejects(()=>publishCanonicalScript(tx,input),/revision changed/);
  await assert.rejects(()=>publishCanonicalScript(tx,{...input,connection:"another-dialer"}),/not found/);
  await assert.rejects(()=>publishCanonicalScript(tx,{...input,expectedRevision:result.revision,source:full+"X"}),/200,000/);
});
