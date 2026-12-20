// Screen coordinates use logical stage units, never backing-buffer pixels.
// Rendering must not update the simulation's camera snapshots.
export function usesScreenCoordinates(sim){
    const c=sim.config;
    if(c.cameraMode==='follow')return false;
    if(c.cameraMode==='unfollow'||c.space==='screen')return true;
    // Match GandiKamera.isTargetFollowingCam, including clone-specific modes.
    return Boolean(sim.boundTarget&&sim.cameraRenderer?._allDrawables?.[sim.boundTarget.drawableID]?.customizedProjection);
}

export function screenWorldMatrix(renderer,out=new Float64Array(6)){
    const p=renderer?._projection,[w,h]=renderer?._nativeSize||[];
    if(!p||!(w>0&&h>0))return null;
    const det=p[0]*p[5]-p[1]*p[4];if(!Number.isFinite(det)||Math.abs(det)<1e-12)return null;
    out.set([2*p[5]/w/det,-2*p[1]/w/det,-2*p[4]/h/det,2*p[0]/h/det,(p[4]*p[13]-p[5]*p[12])/det,(p[1]*p[12]-p[0]*p[13])/det]);
    return out.every(Number.isFinite)?out:null;
}
/**
 * 指针指着世界里的哪一点。
 *
 * 鼠标设备给的是屏幕上的位置。镜头扩展是换掉渲染器的投影来挪、缩、转画面的：屏幕上的点顺着现在的投影
 * 换回去，才是「指着哪儿」。没有镜头时两者是同一个点。
 * @param {object} runtime scratch-vm 的 runtime
 * @returns {?{x: number, y: number}} 没有鼠标设备时是 null
 */
export function pointerInWorld(runtime){
    const mouse=runtime?.ioDevices?.mouse;if(!mouse)return null;
    const x=Number(mouse.getScratchX?.())||0,y=Number(mouse.getScratchY?.())||0,m=screenWorldMatrix(runtime.renderer);
    if(!m)return {x,y};
    // 投影是单精度的，换算回来会差一点点（100 变成 99.99999）：收到万分位，不然正好在格子边上的点会被算进隔壁一格
    const tidy=v=>Math.round(v*1e4)/1e4;
    return {x:tidy(m[0]*x+m[2]*y+m[4]),y:tidy(m[1]*x+m[3]*y+m[5])};
}
export const cameraSignature=renderer=>{const p=renderer?._projection;return p?[p[0],p[1],p[4],p[5],p[12],p[13],...(renderer._nativeSize||[])].join(':'):'';};
export function screenPassProjection(renderer,projection,out){
    const p=renderer._projection,[w,h]=renderer._nativeSize;
    out.fill(0);out[10]=-1;out[15]=1;
    if(projection===p||[0,1,4,5,12,13].every(i=>projection[i]===p[i])){out[0]=2/w;out[5]=2/h;return out;}
    const m=screenWorldMatrix(renderer);if(!m)return null;
    out[0]=projection[0]*m[0]+projection[4]*m[1];out[1]=projection[1]*m[0]+projection[5]*m[1];
    out[4]=projection[0]*m[2]+projection[4]*m[3];out[5]=projection[1]*m[2]+projection[5]*m[3];
    out[12]=projection[0]*m[4]+projection[4]*m[5]+projection[12];out[13]=projection[1]*m[4]+projection[5]*m[5]+projection[13];return out;
}
