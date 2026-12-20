import {scriptParameters, parseScript, normalizeParameters, parameterDeclaration, allowedParameterKey} from './script-parameters.js';
import {compileScript} from './script-language.js';

const SCRIPT_MODULE_LIMIT=32;
export function normalizeModule(input={}){
    const id=String(input.id||'').trim().slice(0,80);if(!id||['__proto__','constructor','prototype'].includes(id))throw Error('脚本模块需要有效 ID');
    let code=String(input.code||'');const declared=scriptParameters(parseScript(code));let parameters=declared.parameters;
    // Older saves and the legacy block may supply definitions outside the code.
    // Mark migrated modules so deleting their declaration never revives old metadata.
    if(!declared.declaration&&input.parameterSource!=='code'&&input.parameters!==undefined){
        parameters=normalizeParameters(input.parameters);
        if(parameters.length)code=parameterDeclaration(parameters)+code;
    }
    if(code.length>32768)throw Error('代码最多 32768 字符');
    return {id,name:String(input.name||id).slice(0,80),code,parameterSource:'code',parameters};
}
export function normalizeScript(input={}){
    input=input&&typeof input==='object'?input:{};
    const params={};for(const [key,value]of Object.entries(input.params||{}).slice(0,16))if(allowedParameterKey(key)&&['number','boolean','string'].includes(typeof value))params[key]=typeof value==='string'?value.slice(0,256):value;
    return {enabled:input.enabled!==false,moduleId:String(input.moduleId||'').slice(0,80),params};
}
export function normalizeModules(input={}){
    const result={};for(const [id,v]of Object.entries(input||{}).slice(0,SCRIPT_MODULE_LIMIT)){
        if(['__proto__','constructor','prototype'].includes(id))continue;
        try{result[id]=normalizeModule({...v,id});}catch{result[id]={id,name:String(v?.name||id),code:String(v?.code||'').slice(0,32768),parameters:[]};}
    }return result;
}
export function validateModule(input){try{const module=normalizeModule(input),program=compileScript(module.code);return {ok:true,module,hooks:program.hooks};}catch(e){return {ok:false,error:e.message,line:e.line||1,column:e.column||1};}}
