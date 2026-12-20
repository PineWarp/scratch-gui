import {parse} from 'acorn';

export const allowedParameterKey=k=>/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(k)&&!['__proto__','constructor','prototype'].includes(k);
export function parameterValue(def,value){
    if(def.type==='number'){const n=Number(value);if(!Number.isFinite(n))throw Error('参数需要有限数值');return Math.max(def.min??-1e6,Math.min(def.max??1e6,n));}
    if(def.type==='boolean')return value===true||value===1||value==='true';
    const text=String(value);if(text.length>256)throw Error('参数文本最多 256 字符');if(def.type==='color'&&!/^#[\da-f]{6}$/i.test(text))throw Error('颜色需要 #RRGGBB');return text;
}
export function normalizeParameters(input=[]){
    if(!Array.isArray(input))throw Error('参数定义需要数组');
    if(input.length>16)throw Error('模块最多 16 个参数');
    const keys=new Set();return input.map(p=>{
        if(!p||typeof p!=='object'||Array.isArray(p))throw Error('每个参数需要普通对象');
        for(const k of Object.keys(p))if(!['key','label','type','default','min','max'].includes(k))throw Error('未知参数定义字段 '+k);
        const key=String(p.key||'');if(!allowedParameterKey(key)||keys.has(key))throw Error('参数名称无效或重复');keys.add(key);
        const type=p.type||'number';if(!['number','boolean','string','color','emitter'].includes(type))throw Error('无效参数类型');
        const item={key,label:String(p.label||key).slice(0,80),type,default:p.default??(type==='boolean'?false:type==='number'?0:type==='color'?'#ffffff':'')};
        if(!['number','string','boolean'].includes(typeof item.default))throw Error('参数默认值需要数值、文本或布尔值');
        for(const k of ['min','max'])if(p[k]!==undefined){if(!Number.isFinite(Number(p[k])))throw Error('参数范围需要数值');item[k]=Number(p[k]);}
        if(item.min>item.max)throw Error('最小值不能大于最大值');item.default=parameterValue(item,item.default);return item;
    });
}
export function parseScript(source){
    if(typeof source!=='string'||source.length>32768)throw Error('代码最多 32768 字符');
    try{return parse(source,{ecmaVersion:2022,locations:true});}catch(e){e.line=e.loc?.line||1;e.column=(e.loc?.column||0)+1;throw e;}
}
// Read declarations as data, never execute them or allocate them per particle.
export function scriptParameters(ast){
    const fail=(node,message)=>{const e=Error(message);e.line=node.loc.start.line;e.column=node.loc.start.column+1;throw e;};
    let declaration=null,parameters=[],nodes=0;
    const literal=(node,depth=0)=>{
        if(!node)throw Error('参数声明不能包含空项');
        if(++nodes>1024||depth>8)fail(node,'参数声明过于复杂');
        if(node.type==='Literal'&&!node.regex&&!node.bigint)return node.value;
        if(node.type==='UnaryExpression'&&['+','-'].includes(node.operator)&&node.argument.type==='Literal'&&typeof node.argument.value==='number')return node.operator==='-'?-node.argument.value:node.argument.value;
        if(node.type==='ArrayExpression')return node.elements.map(n=>literal(n,depth+1));
        if(node.type==='ObjectExpression'){
            const result=Object.create(null);
            for(const p of node.properties){
                if(p.type!=='Property'||p.kind!=='init'||p.method||p.computed||p.shorthand)fail(p,'参数声明只支持普通固定字段');
                const key=p.key.name??p.key.value;
                if(!allowedParameterKey(key)||Object.hasOwn(result,key))fail(p,'参数声明字段无效或重复');
                result[key]=literal(p.value,depth+1);
            }return result;
        }
        fail(node,'参数声明只支持静态字面量，不能调用函数或引用变量');
    };
    for(const node of ast.body){
        if(node.type!=='VariableDeclaration'||!node.declarations.some(d=>d.id.name==='parameters'))continue;
        if(declaration||node.kind!=='const'||node.declarations.length!==1)fail(node,'参数请单独声明为 const parameters = [...]');
        declaration=node;const value=node.declarations[0].init;
        if(value?.type!=='ArrayExpression')fail(node,'parameters 需要数组字面量');
        try{parameters=normalizeParameters(literal(value));}catch(e){if(!e.line){e.line=node.loc.start.line;e.column=node.loc.start.column+1;}throw e;}
    }
    return {declaration,parameters};
}
export const parameterDeclaration=parameters=>'const parameters = [\n'+parameters.map(p=>'    '+JSON.stringify(p)).join(',\n')+'\n];\n\n';
