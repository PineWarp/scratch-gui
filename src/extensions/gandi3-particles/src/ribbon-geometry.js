const INSTANCE_STRIDE=16;

// The cross-section of adjacent segments meets at the same miter line. Very
// sharp reversals use independent butt caps instead of unbounded spikes.
const shear=(a,b,c,tx,ty)=>{
    if(!a||!b||!c||a.break||b.break||c.break)return 0;
    const ux=b.x-a.x,uy=b.y-a.y,vx=c.x-b.x,vy=c.y-b.y,ul=Math.hypot(ux,uy),vl=Math.hypot(vx,vy);
    if(ul<1e-6||vl<1e-6)return 0;
    const dot=(ux*vx+uy*vy)/ul/vl;if(dot<-.8660254)return 0;
    const nx=uy/ul+vy/vl,ny=-ux/ul-vx/vl,denominator=nx*ty-ny*tx;
    return Math.abs(denominator)>1e-6?(nx*tx+ny*ty)/denominator:0;
};
export function writeRibbonGeometry(points,index,halfA,halfB,out,k){
    const a=points[index-1],b=points[index];if(!a||!b||a.break||b.break)return false;
    const dx=b.x-a.x,dy=b.y-a.y,length=Math.hypot(dx,dy);if(length<1e-6)return false;
    const tx=dx/length,ty=dy/length;
    out[k]=(a.x+b.x)/2;out[k+1]=(a.y+b.y)/2;out[k+2]=Math.max(halfA,halfB)*2;out[k+3]=length;
    out[k+4]=Math.atan2(dx,dy);out[k+5]=0;out[k+6]=1;
    out[k+12]=halfA;out[k+13]=halfB;
    out[k+14]=shear(points[index-2],a,b,tx,ty);out[k+15]=shear(a,b,points[index+1],tx,ty);
    return true;
}
export const instanceRadius=(data,k)=>{
    const halfWidth=data[k+2]/2,halfHeight=data[k+3]/2;
    return Math.hypot(halfWidth,halfHeight+(data[k+6]?halfWidth*Math.max(Math.abs(data[k+14]),Math.abs(data[k+15])):0));
};

// The GPU draws two triangles, not a bilinear patch. Match those barycentric
// coordinates in the bounded CPU optical fallback without allocating per pixel.
const triangle=(x,y,ax,ay,bx,by,cx,cy,second,out)=>{
    const det=(by-cy)*(ax-cx)+(cx-bx)*(ay-cy);if(Math.abs(det)<1e-9)return false;
    const a=((by-cy)*(x-cx)+(cx-bx)*(y-cy))/det,b=((cy-ay)*(x-cx)+(ax-cx)*(y-cy))/det,c=1-a-b;
    if(a<-1e-6||b<-1e-6||c<-1e-6)return false;
    out[0]=second?-a+b+c:-a+b-c;out[1]=second?a-b+c:-a-b+c;return true;
};
export function ribbonLocalAt(data,k,x,y,out,expand=1){
    const a=data[k+12]*expand,b=data[k+13]*expand,h=data[k+3]/2,sa=data[k+14],sb=data[k+15];
    return triangle(x,y,-a,-h-a*sa,a,-h+a*sa,-b,h-b*sb,false,out)||
        triangle(x,y,-b,h-b*sb,a,-h+a*sa,b,h+b*sb,true,out);
}
