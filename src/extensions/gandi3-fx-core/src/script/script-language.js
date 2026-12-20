import {parseScript, scriptParameters} from './script-parameters.js';

export const SCRIPT_LIMITS={source:32768,functions:32,nodes:8192,depth:24,callback:4096,step:1000000};
const natives=new WeakSet(),views=new WeakMap(),readonly=new WeakSet(),opaque=new WeakMap();
const forbidden=new Set(['__proto__','prototype','constructor']);
const validKey=key=>{key=String(key);if(forbidden.has(key)||key.length>80)throw Error('不支持的属性名');return key;};
export const scriptFunction=fn=>{natives.add(fn);return fn;};
export const scriptReadonly=value=>{readonly.add(value);return value;};
export const scriptView=(get,set)=>{const value=Object.create(null);views.set(value,{get,set});return value;};
// Copy interpreter-owned configuration without exposing host views or callable handles.
export function scriptJSON(value){
    let count=0,bytes=0;const seen=new Set(),charge=n=>{bytes+=n;if(bytes>65536)throw Error('命令配置超过 64KB 预算');};
    const visit=(v,depth=0)=>{if(++count>4096||depth>12)throw Error('命令配置超过大小预算');charge(16);
        if(v===null||typeof v==='boolean')return v;
        if(typeof v==='number'){if(!Number.isFinite(v))throw Error('命令配置需要有限数值');return v;}
        if(typeof v==='string'){if(v.length>4096)throw Error('命令文本超过 4096 字符');charge(v.length*2);return v;}
        if(typeof v!=='object'||views.has(v)||opaque.has(v)||seen.has(v))throw Error('命令只接受普通 JSON 配置，不能传入宿主对象');
        seen.add(v);const out=Array.isArray(v)?[]:{};for(const [key,descriptor]of Object.entries(Object.getOwnPropertyDescriptors(v))){if(Array.isArray(v)&&key==='length')continue;if(!descriptor.enumerable)continue;validKey(key);charge(key.length*2);if(!('value'in descriptor))throw Error('命令配置不接受访问器');out[key]=visit(descriptor.value,depth+1);}seen.delete(v);return out;
    };return visit(value);
}
const primitive=value=>{if(value!==null&&typeof value==='object'||typeof value==='function')throw Error('运算需要数值、文本或布尔值');return value;};
const bounded=value=>{if(typeof value==='string'&&value.length>4096)throw Error('文本超过 4096 字符');if(typeof value==='number'&&!Number.isFinite(value))throw Error('运算结果不是有限数值');return value;};
const get=(object,key)=>{
    key=validKey(key);if(views.has(object))return views.get(object).get(key);
    if(typeof object==='string'&&key==='length')return object.length;
    if(!object||typeof object!=='object'||opaque.has(object))throw Error('无法读取此属性');
    return Object.hasOwn(object,key)?object[key]:undefined;
};
const set=(object,key,value)=>{
    key=validKey(key);bounded(value);if(views.has(object)){const view=views.get(object);if(!view.set)throw Error('此对象只读');return view.set(key,value);}
    if(!object||typeof object!=='object'||readonly.has(object)||opaque.has(object))throw Error('此对象只读');
    if(Array.isArray(object)){if(!/^\d+$/.test(key)||Number(key)>=64)throw Error('数组最多 64 项');}
    else if(!Object.hasOwn(object,key)&&Object.keys(object).length>=32)throw Error('对象最多 32 个字段');
    object[key]=value;return value;
};
const math=Object.create(null);
for(const key of ['abs','min','max','floor','ceil','round','sqrt','pow','sin','cos','tan','atan2','hypot','sign','exp','log'])math[key]=scriptFunction((...args)=>bounded(Math[key](...args.map(primitive))));
math.PI=Math.PI;math.E=Math.E;scriptReadonly(math);
const binary={'+':(a,b)=>a+b,'-':(a,b)=>a-b,'*':(a,b)=>a*b,'/':(a,b)=>a/b,'%':(a,b)=>a%b,'**':(a,b)=>a**b,
    '<':(a,b)=>a<b,'<=':(a,b)=>a<=b,'>':(a,b)=>a>b,'>=':(a,b)=>a>=b,'===':(a,b)=>a===b,'!==':(a,b)=>a!==b,'==':(a,b)=>a==b,'!=':(a,b)=>a!=b,
    '&':(a,b)=>a&b,'|':(a,b)=>a|b,'^':(a,b)=>a^b,'<<':(a,b)=>a<<b,'>>':(a,b)=>a>>b,'>>>':(a,b)=>a>>>b};
const RETURN=Symbol(),BREAK=Symbol(),CONTINUE=Symbol();
class ScriptError extends Error{constructor(message,line=1,column=1){super(message);this.line=line;this.column=column;}}
/** 这一步所有脚本共用的指令预算用完了。不是脚本出错：下一步预算重置后照常跑。 */
export class BudgetExhausted extends Error{constructor(){super('本步脚本指令预算已用完');this.budgetExhausted=true;}}

// Source becomes a bounded instruction tree. It is never passed to eval or
// Function; only explicit particle/context views and pure math are reachable.
export function compileScript(source,{hooks=['onSpawn','onUpdate','onCollision','onContactEnd','onDeath']}={}){
    if(typeof source!=='string'||source.length>SCRIPT_LIMITS.source)throw new ScriptError('代码最多 32768 字符');
    const ast=parseScript(source),{declaration}=scriptParameters(ast);
    const functions=new Map();let nodes=0;
    const fail=(node,message)=>{throw new ScriptError(message,node.loc.start.line,node.loc.start.column+1);};
    for(const node of ast.body){
        if(node.type==='EmptyStatement'||node===declaration)continue;
        if(node.type!=='FunctionDeclaration'||node.async||node.generator||!node.id)fail(node,'顶层只支持命名函数和 const parameters 参数声明');
        if(functions.has(node.id.name)||functions.size>=SCRIPT_LIMITS.functions)fail(node,'函数重复或超过 32 个');
        const handle=Object.create(null),fn={name:node.id.name,node,handle,frames:[]};opaque.set(handle,fn);functions.set(fn.name,fn);
    }
    const globals=new Map([['Math',math],['undefined',undefined],...Array.from(functions,([key,fn])=>[key,fn.handle])]);
    const charge=(state,node)=>{
        state.line=node.loc.start.line;state.column=node.loc.start.column+1;
        // 单次回调超限是脚本自己的问题（死循环）；这一步所有脚本共用的总预算用完不是 ——
        // 分开抛，调用方据此决定「报错停用」还是「这一步先不跑了」。
        if(--state.left<0)throw Error('脚本超过执行指令预算');
        if(--state.budget.left<0)throw new BudgetExhausted();
    };
    for(const fn of functions.values()){
        let slots=0,loops=0,scopes=[new Map()];
        const declare=(node,name,constant=false)=>{validKey(name);if(scopes.at(-1).has(name))fail(node,'重复变量 '+name);const slot={index:slots++,constant};scopes.at(-1).set(name,slot);return slot;};
        const resolve=(node,name)=>{for(let i=scopes.length-1;i>=0;i--)if(scopes[i].has(name))return scopes[i].get(name);if(globals.has(name))return {global:true,value:globals.get(name),constant:true};fail(node,'未知变量 '+name);};
        const wrap=(node,operation)=>{if(++nodes>SCRIPT_LIMITS.nodes)fail(node,'脚本语法节点过多');return (env,state)=>{charge(state,node);return operation(env,state);};};
        const keyExpr=node=>node.computed?expr(node.property):()=>node.property.name;
        const assign=(node,right,op='=',postfix=false)=>{
            let read,write;
            if(node.type==='Identifier'){const slot=resolve(node,node.name);if(slot.constant)fail(node,'不能修改常量 '+node.name);read=e=>e[slot.index];write=(e,s,v)=>e[slot.index]=v;}
            else if(node.type==='MemberExpression'){
                const object=expr(node.object),key=keyExpr(node);
                return (env,state)=>{const o=object(env,state),k=key(env,state),old=op==='='?undefined:get(o,k),value=right(env,state);
                    const result=op==='='?value:bounded(binary[op.slice(0,-1)](primitive(old),primitive(value)));set(o,k,result);return postfix?old:result;};
            }else fail(node,'赋值目标需要变量或粒子属性');
            return (env,state)=>{const old=op==='='?undefined:read(env),value=right(env,state),result=op==='='?value:bounded(binary[op.slice(0,-1)](primitive(old),primitive(value)));write(env,state,result);return postfix?old:result;};
        };
        const expr=node=>{
            if(!node)return ()=>undefined;let operation;
            switch(node.type){
            case 'Literal':if(node.regex||node.bigint)fail(node,'不支持正则或 BigInt');bounded(node.value);operation=()=>node.value;break;
            case 'Identifier':{const slot=resolve(node,node.name);operation=slot.global?()=>slot.value:e=>e[slot.index];break;}
            case 'MemberExpression':{if(node.optional)fail(node,'不支持可选链');const object=expr(node.object),key=keyExpr(node);operation=(e,s)=>get(object(e,s),key(e,s));break;}
            case 'BinaryExpression':{const op=binary[node.operator];if(!op)fail(node,'不支持运算符 '+node.operator);const a=expr(node.left),b=expr(node.right);operation=(e,s)=>bounded(op(primitive(a(e,s)),primitive(b(e,s))));break;}
            case 'LogicalExpression':{const a=expr(node.left),b=expr(node.right);operation=(e,s)=>{const v=a(e,s);return node.operator==='&&'?(v?b(e,s):v):node.operator==='||'?(v?v:b(e,s)):(v==null?b(e,s):v);};break;}
            case 'UnaryExpression':{const a=expr(node.argument);if(!['!','-','+','~','typeof'].includes(node.operator))fail(node,'不支持此一元操作');operation=(e,s)=>{const v=primitive(a(e,s));return bounded(node.operator==='!'?!v:node.operator==='-'?-v:node.operator==='+'?+v:node.operator==='~'?~v:typeof v);};break;}
            case 'ConditionalExpression':{const a=expr(node.test),b=expr(node.consequent),c=expr(node.alternate);operation=(e,s)=>a(e,s)?b(e,s):c(e,s);break;}
            case 'ArrayExpression':{if(node.elements.length>64)fail(node,'数组最多 64 项');const values=node.elements.map(expr);operation=(e,s)=>{if(++s.allocations>128)throw Error('单次回调创建对象过多');return values.map(v=>v(e,s));};break;}
            case 'ObjectExpression':{if(node.properties.length>32)fail(node,'对象最多 32 个字段');const entries=node.properties.map(p=>{
                if(p.type!=='Property'||p.kind!=='init'||p.method||p.computed)fail(p,'对象仅支持普通固定字段');const key=validKey(p.key.name??p.key.value);return [key,expr(p.value)];
            });operation=(e,s)=>{if(++s.allocations>128)throw Error('单次回调创建对象过多');const v=Object.create(null);for(const [key,read]of entries)v[key]=read(e,s);return v;};break;}
            case 'AssignmentExpression':if(node.operator!=='='&&!binary[node.operator.slice(0,-1)])fail(node,'不支持赋值操作');operation=assign(node.left,expr(node.right),node.operator);break;
            case 'UpdateExpression':operation=assign(node.argument,()=>1,node.operator==='++'?'+=':'-=',!node.prefix);break;
            case 'CallExpression':{if(node.optional||node.arguments.length>16)fail(node,'调用最多 16 个参数');const callee=expr(node.callee),args=node.arguments.map(expr);operation=(e,s)=>{
                const callable=callee(e,s),values=args.map(a=>a(e,s));if(natives.has(callable))return bounded(callable(...values));const target=opaque.get(callable);if(!target)throw Error('此值不可调用');return invoke(target,values,s);
            };break;}
            default:fail(node,'不支持的语法：'+node.type);
            }return wrap(node,operation);
        };
        const block=(list,newScope=true)=>{if(newScope)scopes.push(new Map());const statements=list.map(statement);if(newScope)scopes.pop();return (e,s)=>{for(const run of statements){const result=run(e,s);if(result)return result;}};};
        const statement=node=>{
            let run;
            switch(node.type){
            case 'EmptyStatement':run=()=>{};break;
            case 'BlockStatement':run=block(node.body);break;
            case 'ExpressionStatement':{const value=expr(node.expression);run=(e,s)=>{value(e,s);};break;}
            case 'VariableDeclaration':{if(!['let','const'].includes(node.kind))fail(node,'变量请使用 let 或 const；不支持 var 提升');const vars=node.declarations.map(d=>{
                if(d.id.type!=='Identifier')fail(d,'不支持解构');const read=expr(d.init),slot=declare(d,d.id.name,node.kind==='const');return [slot.index,read];
            });run=(e,s)=>{for(const [index,read]of vars)e[index]=read(e,s);};break;}
            case 'IfStatement':{const test=expr(node.test),yes=statement(node.consequent),no=node.alternate?statement(node.alternate):()=>{};run=(e,s)=>test(e,s)?yes(e,s):no(e,s);break;}
            case 'ReturnStatement':{const value=expr(node.argument);run=(e,s)=>{s.returnValue=value(e,s);return RETURN;};break;}
            case 'WhileStatement':case 'ForStatement':{
                scopes.push(new Map());const init=node.init?(node.init.type==='VariableDeclaration'?statement(node.init):expr(node.init)):()=>{},test=node.test?expr(node.test):()=>true,update=expr(node.update);
                loops++;const body=statement(node.body);loops--;scopes.pop();
                run=(e,s)=>{init(e,s);while(test(e,s)){charge(s,node);const result=body(e,s);if(result===RETURN)return result;if(result===BREAK)break;update(e,s);}};break;
            }
            case 'BreakStatement':case 'ContinueStatement':if(!loops||node.label)fail(node,'break/continue 只能用于当前循环');run=()=>node.type==='BreakStatement'?BREAK:CONTINUE;break;
            default:fail(node,'不支持的语法：'+node.type);
            }return wrap(node,run);
        };
        fn.params=fn.node.params.map(p=>{if(p.type!=='Identifier')fail(p,'参数只能是名称');return declare(p,p.name).index;});
        fn.body=block(fn.node.body.body,false);fn.slots=slots;delete fn.node;
    }
    function invoke(fn,args,state){
        if(++state.depth>SCRIPT_LIMITS.depth)throw Error('函数调用层数超过 24');
        const frame=fn.frames[state.depth]||(fn.frames[state.depth]=new Array(fn.slots));frame.fill(undefined);
        for(let i=0;i<fn.params.length;i++)frame[fn.params[i]]=args[i];
        try{state.returnValue=undefined;const result=fn.body(frame,state);return result===RETURN?state.returnValue:undefined;}finally{state.depth--;}
    }
    const state={};return {hooks:[...functions.keys()].filter(k=>hooks.includes(k)),
        execute(hook,args,budget={left:SCRIPT_LIMITS.step}){
            const fn=functions.get(hook);if(!fn)return;
            Object.assign(state,{left:SCRIPT_LIMITS.callback,budget,depth:0,line:1,column:1,allocations:0,returnValue:undefined});
            try{return invoke(fn,args,state);}catch(error){if(error?.budgetExhausted)throw error;throw new ScriptError(error.message,state.line,state.column);}
        }};
}
