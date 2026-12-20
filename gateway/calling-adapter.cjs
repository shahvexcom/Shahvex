'use strict';

const { compileCallingScript } = require('./script-budget.cjs');
const providerByIntegration = {
  'audiosocket-ollama':'ollama', 'audiosocket-groq':'groq', 'sip-groq':'groq', 'sip-cerebras':'cerebras',
};

/** Adapter seam used only after the transport authenticates and identifies the route. */
function createCallingAdapter({registry, loadPublication, integration, validateAssignment, canonicalAssignment}) {
  const provider=providerByIntegration[integration];
  if (!provider) throw Error('Unsupported integration.');
  return {
    status(id) { return registry.status(id); },
    transportCandidates(connection,extension) { return registry.transportCandidates(connection,extension).filter(row=>row.integration===integration); },
    candidates(route) {
      if (!integration.startsWith('sip-')) return [];
      return registry.sipCandidates(route.connection, route.campaign, route.extension).filter(row=>row.integration===integration);
    },
    async admit(route) {
      const binding=registry.binding(route.id);
      if (!binding?.enabled || binding.integration!==integration) throw Error('No active binding.');
      if (validateAssignment && !await validateAssignment(route)) throw Error('Missing canonical campaign assignment.');
      const pin=async(database)=>{
        const publication=await loadPublication(route.connection,route.campaign,database);
        return {...registry.admit({...route,integration,publication,expectedBinding:binding.revision,
          ...(canonicalAssignment && {bindingCampaign:binding.campaign})}),publication,
          release(){return registry.release(this.callId,route.id);}};
      };
      const call=await (canonicalAssignment ? canonicalAssignment(route,pin) : pin());
      const {publication}=call;
      // Admission has pinned the exact source. The worker only receives mandatory content and bounded facts.
      return {
        ...call,provider,
        campaignExecution:call.config.override===undefined ? publication?.compiled : undefined,
        callControls:publication?.callControls,
        workerConfig: { ...call.config.session, script:call.compiled.mandatory, replyProvider:provider === 'cerebras' ? 'groq' : provider },
        context(utterance) {return { mandatory:call.compiled.mandatory, references:call.compiled.references(utterance) };},
        release() {return call.release();},
      };
    },
    compile(source,budget) {return compileCallingScript(source,{...budget,provider});},
  };
}
module.exports={createCallingAdapter};
