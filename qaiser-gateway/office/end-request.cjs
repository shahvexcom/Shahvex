'use strict';
const {norm}=require('./script-plan.cjs');
function wantsEnd(text){
 const t=norm(text);
 if(/\b(?:don't|do not|never|not to|why|what if|should i|if you|if i)\b/.test(t))return false;
 return /\b(?:hang ?up|hang the phone up|hang (?:it|this call) up|(?:end|stop|cut|disconnect|terminate|finish) (?:this|the|our|my|your) (?:phone )?call|disconnect me|put (?:the )?phone down|call (?:ko )?(?:band|cut|khatam) (?:kar|kr)(?:do| do|o)?|phone (?:rakh|band) (?:do|karo))\b/.test(t)||
   /^(?:please )?(?:disconnect|end it|cut it|let me go|i (?:need|have) to go|i gotta go)(?: please| now)?$/.test(t);
}
function allowsContinue(text){
 const t=norm(text);
 return /^(?:yes|yeah|yep|sure|okay|ok|fine|alright|all right|go ahead|continue|keep going|carry on|tell me|theek hai|theek hay|karo)(?: (?:please|then|you can|go ahead|continue|tell me|carry on|keep going|that's fine|karo))*$/.test(t);
}
module.exports={wantsEnd,allowsContinue};
