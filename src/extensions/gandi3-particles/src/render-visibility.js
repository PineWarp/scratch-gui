// Transform the actual four vertices, including ribbon miter extension. One
// scratch array is reused for all instances; no per-particle JS objects.
function projectedBounds(data,k,projection,expand,out){
    const cs=Math.cos(data[k+4]),sn=Math.sin(data[k+4]),ribbon=data[k+6];
    const px=projection[0]*data[k]+projection[4]*data[k+1]+projection[12],py=projection[1]*data[k]+projection[5]*data[k+1]+projection[13];
    const ax=projection[0]*cs-projection[4]*sn,ay=projection[1]*cs-projection[5]*sn;
    const bx=projection[0]*sn+projection[4]*cs,by=projection[1]*sn+projection[5]*cs;
    if(!ribbon){
        const hx=data[k+2]/2*expand,hy=data[k+3]/2*expand;
        const dx=Math.abs(ax*hx)+Math.abs(bx*hy),dy=Math.abs(ay*hx)+Math.abs(by*hy);
        out[0]=px-dx;out[1]=px+dx;out[2]=py-dy;out[3]=py+dy;return out;
    }
    let left=Infinity,right=-Infinity,bottom=Infinity,top=-Infinity;
    for(let end=0;end<2;end++)for(let side=-1;side<=1;side+=2){
        const lx=side*(ribbon?data[k+12+end]:data[k+2]/2)*expand;
        const ly=(end?1:-1)*data[k+3]/2*(ribbon?1:expand)+(ribbon?lx*data[k+14+end]:0);
        const x=px+lx*ax+ly*bx,y=py+lx*ay+ly*by;
        left=Math.min(left,x);right=Math.max(right,x);bottom=Math.min(bottom,y);top=Math.max(top,y);
    }
    out[0]=left;out[1]=right;out[2]=bottom;out[3]=top;return out;
}

export function selectVisible(data,count,projection,expand,out,{culling=true}={}){
    const bounds=new Float64Array(4);let visible=0,culled=0,fill=0;
    for(let n=0;n<count;n++){
        const k=n*(/* inlined export .INSTANCE_STRIDE */16);projectedBounds(data,k,projection,expand,bounds);
        const width=Math.max(0,Math.min(1,bounds[1])-Math.max(-1,bounds[0]));
        const height=Math.max(0,Math.min(1,bounds[3])-Math.max(-1,bounds[2]));
        const transparent=data[k+11]<=0&&(!data[k+6]||data[k+7]<=0);
        if(culling&&(!width||!height||transparent)){culled++;continue;}
        fill+=width*height/4;
        const to=visible++*(/* inlined export .INSTANCE_STRIDE */16);if(out!==data||to!==k)for(let i=0;i<(/* inlined export .INSTANCE_STRIDE */16);i++)out[to+i]=data[k+i];
    }
    return {count:visible,culled,fill};
}
