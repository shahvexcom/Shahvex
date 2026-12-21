'use strict';
const {withdrawsHumanRequest}=require('../../gateway/handoff-intent.cjs');
const {isDirectedAbuse,isHarassment}=require('../../gateway/customer-conduct.cjs');

// Recognize a request and a human destination together. Never use customer
// words as a dial string, group name or transfer announcement.
const person=String.raw`(?:(?:an?|the|your|one of your) )?(?:(?:actual|real|live|human|licensed|product|customer|service|support|sales|senior) )*(?:human(?: being)?|person|people|agents?|operator|rep|representative|specialist|advis[oe]r|supervisor|manager|team member|(?:someone|somebody)(?: else| real| on your team| in (?:sales|support|charge)| who can help(?: me)?)?|customer service|support team|sales team|customer support)`;
const destination=new RegExp('^'+person+'$');
const onLine=new RegExp('^(?:get|put|bring) '+person+' on(?: the (?:phone|line|call))?$');
const command=/^(?:(?:can|could|would|will) you |(?:i want|i need|i'd like) you to )?(?:(?:please|just|kindly) )*/;
const preference=/^(?:(?:can|could|may|would) i |(?:i(?:'d| would) (?:like|prefer|rather)|i (?:really |just )?(?:need|want|prefer)|i wanna|let me) (?:to )?)/;
const speak=/^(?:talk|speak|chat|deal) (?:directly )?(?:to|with) /;
const route=/^(?:(?:pass|hand|send|switch|route|forward|transfer|connect) (?:me|(?:my|this|the) call)(?: over)?|put me (?:through|on|in touch)|transfer|connect|(?:be |get )?(?:transferred|connected)) (?:to|with) /;

function requested(text){
 const t=String(text||'').toLowerCase().replace(/’/g,"'").replace(/[^a-z0-9']+/g,' ').trim();
 if(!t||t.length>240||withdrawsHumanRequest(text)||
    /\b(?:not|don't|dont|never|no|cancel|stop|later|tomorrow|after|until|unless|if|maybe|might|perhaps|whether|before|when|why|what|how|where|said|asked|example|instead of|without|wouldn't|can't|won't|wait|hold on|forget it|changed my mind)\b/.test(t))return false;
 const clause=t.replace(/^(?:(?:please|just|now|hey|okay|ok|yeah|yes|hi|hello|kindly|instead|go ahead and) )+/,'')
   .replace(/(?: (?:please|instead|now|right now|right away|immediately|directly))+$/,'');
 if(/^(?:agent|operator|representative)$/.test(clause))return true;
 if(destination.test(clause)&&/\b(?:please|now|right away|instead)\b/.test(t))return true;
 const core=clause.replace(command,'');
 if(onLine.test(core)||/^(?:(?:transfer|connect) (?:me|(?:my|this|the) call)|put me through)$/.test(core))return true;
 const target=core.replace(/^(?:get|give|find|bring) me /,'').replace(route,'');
 if(target!==core&&destination.test(target))return true;
 const ask=clause.replace(preference,'').replace(/^(?:please|just) /,'');
 if(ask!==clause)return destination.test(ask.replace(speak,'').replace(route,'').replace(/^(?:get|have) /,''));
 return speak.test(clause)&&destination.test(clause.replace(speak,''));
}
const abusive=text=>isDirectedAbuse(text)||isHarassment(text);
module.exports={requested,abusive};
