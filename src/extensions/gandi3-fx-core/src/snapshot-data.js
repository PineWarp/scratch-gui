const MAX_BYTES=16*1024*1024,MAX_NODES=750000;
export function copyRuntimeSnapshot(input){
    let bytes=0,nodes=0;const visiting=new Set(),encoder=new TextEncoder(),lengths=new Map();
    const charge=n=>{bytes+=n;if(bytes>MAX_BYTES)throw Error('运行快照超过 16 MiB 导出预算');};
    const string=value=>{if(value.length>MAX_BYTES)throw Error('运行快照超过 16 MiB 导出预算');let length=lengths.get(value);if(length===undefined){length=encoder.encode(JSON.stringify(value)).length;if(value.length<128&&lengths.size<512)lengths.set(value,length);}charge(length);return value;};
    const visit=(value,depth)=>{
        if(++nodes>MAX_NODES||depth>32)throw Error('运行快照超过节点或深度预算');
        if(value===null){charge(4);return null;}
        if(typeof value==='number'){if(!Number.isFinite(value))throw Error('运行快照包含非有限数值');charge(String(value).length);return value===0?0:value;}
        if(typeof value==='boolean'){charge(value?4:5);return value;}
        if(typeof value==='string')return string(value);
        if(!value||typeof value!=='object'||visiting.has(value))throw Error('运行快照包含不可序列化数据');
        const array=Array.isArray(value),proto=Object.getPrototypeOf(value);if(!array&&proto!==Object.prototype&&proto!==null)throw Error('运行快照不能包含宿主对象');
        const keys=Object.keys(value);if(array&&(value.length>MAX_NODES||keys.length!==value.length||keys.some((key,i)=>key!==String(i))))throw Error('运行快照数组必须连续且在节点预算内');
        visiting.add(value);charge(2);const result=array?[]:{};
        for(const key of keys){
            const descriptor=Object.getOwnPropertyDescriptor(value,key);if(!descriptor||!Object.hasOwn(descriptor,'value'))throw Error('运行快照不能包含属性访问器');
            // Ordinary JSON object fields may be absent; arrays must stay dense.
            if(descriptor.value===undefined&&!array)continue;
            charge(1);if(!array){string(key);charge(1);}
            const next=visit(descriptor.value,depth+1);Object.defineProperty(result,key,{value:next,enumerable:true,writable:true,configurable:true});
        }
        visiting.delete(value);return result;
    };
    return visit(input,0);
}

