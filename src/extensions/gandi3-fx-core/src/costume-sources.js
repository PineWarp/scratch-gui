// Persistent references use names after reload, because Scratch target IDs change.
const PREFIX='costume-ref:';
// 造型的文件夹现在是独立的 folder 字段（`/` 分隔），name 是纯名字。引擎存档和旧作品里存的仍是
// 「全名」（文件夹各级用 // 连上名字），所以按名字找造型时两种都认。
export const costumeFullName=c=>c?.folder?`${String(c.folder).split('/').join('//')}//${c.name}`:c?.name;
export const costumeIs=(c,x)=>c?.name===x||costumeFullName(c)===x;
const originals=runtime=>(runtime.targets||[]).filter(t=>t.isOriginal!==false);
export const costumeReference=(target,costume)=>PREFIX+encodeURIComponent(JSON.stringify({
    targetId:target.id,targetName:target.getName?.()||target.sprite?.name||'',stage:Boolean(target.isStage),
    costumeName:costume.name,assetId:costume.assetId||costume.asset?.assetId||''
}));
export function resolveCostume(runtime,source,current){
    let target=current,name,assetId;
    if(source.startsWith(PREFIX)){
        let ref;try{ref=JSON.parse(decodeURIComponent(source.slice(PREFIX.length)));}catch{throw Error('造型引用无效');}
        const targets=originals(runtime);
        target=targets.find(t=>t.id===ref.targetId)||targets.find(t=>ref.stage?t.isStage:!t.isStage&&(t.getName?.()||t.sprite?.name)===ref.targetName);
        name=ref.costumeName;assetId=ref.assetId;
    }else if(source.startsWith('costume:'))name=source.slice(8);
    else return null;
    const costumes=target?.getCostumes?.()||[];
    const costume=name==='current'&&!source.startsWith(PREFIX)?costumes[target.currentCostume]:
        costumes.find(c=>costumeIs(c,name))||costumes.find(c=>assetId&&(c.assetId||c.asset?.assetId)===assetId);
    if(!costume?.asset)throw Error('找不到引用的角色或造型');
    return {target,costume};
}
export function costumeMenu(runtime){
    const items=originals(runtime).flatMap(target=>(target.getCostumes?.()||[]).map(costume=>({
        value:costumeReference(target,costume),text:`${target.isStage?'舞台':target.getName?.()||target.sprite?.name} · ${costume.name}`
    })));
    return items.length?items:[{value:'',text:'没有可用造型'}];
}
export function costumePicker(panel,group,runtime,label,apply){
    const select=document.createElement('select');
    const refresh=()=>{const prompt=document.createElement('option');prompt.value='';prompt.textContent='选择角色造型…';
        select.replaceChildren(prompt,...costumeMenu(runtime).filter(x=>x.value).map(item=>{const o=document.createElement('option');o.value=item.value;o.textContent=item.text;return o;}));};
    refresh();select.addEventListener('focus',refresh);
    select.addEventListener('change',()=>{if(select.value)apply(select.value);select.value='';});
    panel._field(group,label,select);return select;
}
