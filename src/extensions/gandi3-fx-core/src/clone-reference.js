// Shared across independently bundled extensions and hot replacements. Neither
// the Runtime token nor the WeakMap enters SB3 target.extensionStorage.
const KEY=Symbol.for('gandi.fx.clone-references.v1');
function state(runtime){
    if(!runtime[KEY])Object.defineProperty(runtime,KEY,{value:{token:globalThis.crypto.randomUUID(),targets:new WeakMap()}});
    return runtime[KEY];
}
export function captureCloneReference(runtime,target){
    if(!target||target.isOriginal!==false||target.isStage||!(runtime.targets||[]).includes(target))throw Error('运行存档克隆引用已失效');
    const s=state(runtime);let identity=s.targets.get(target);
    if(!identity){identity=globalThis.crypto.randomUUID();s.targets.set(target,identity);}
    return {runtime:s.token,targetId:target.id,identity};
}
export function resolveCloneReference(runtime,reference){
    const s=runtime[KEY];
    if(!reference||!s||reference.runtime!==s.token||typeof reference.targetId!=='string'||typeof reference.identity!=='string')throw Error('克隆运行存档只能恢复到原 Runtime 中仍存在的克隆');
    const matches=(runtime.targets||[]).filter(t=>t.isOriginal===false&&!t.isStage&&t.id===reference.targetId&&s.targets.get(t)===reference.identity);
    if(matches.length!==1)throw Error('存档克隆已删除或被替换，不能绑定同名或复用 ID 的新克隆');
    return matches[0];
}
