// Optional geometry provider. Shared by independently loaded extension bundles;
// it lives on the drawable and is removed with that drawable's custom geometry.
const KEY=Symbol.for('gandi.fx.normalSurface.v1');
export const normalSurfaceFor=drawable=>drawable?.[KEY]?.version===1?drawable[KEY]:null;
export function registerNormalSurface(drawable,provider){
    if(normalSurfaceFor(drawable))throw Error('角色已经注册自定义法线几何');
    Object.defineProperty(drawable,KEY,{configurable:true,value:provider});
    return ()=>{if(drawable[KEY]===provider)delete drawable[KEY];};
}
