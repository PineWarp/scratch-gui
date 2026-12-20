import {normalizeModule} from '@gandi-engine/fx-core/src/script/script-model.js';

export const EMPTY_SCRIPT=`// 在此数组声明需要显示的属性；不需要参数时保持为空。
const parameters = [];

function onSpawn(p, ctx) {
    // 每颗新生粒子执行一次，可在 p.data 中保存自定义数值。
}

function onUpdate(p, ctx) {
    // ctx.dt 为本步秒数，例如：p.vx += 10 * ctx.dt;
}
`;
const RAIN_SCRIPT=normalizeModule({id:'rainGround',name:'按落地高度转换',code:`const parameters = [
    {key:'rippleEmitter',label:'涟漪发射器',type:'emitter',default:'ripples'},
    {key:'farY',label:'远处落地 Y',type:'number',default:-20},
    {key:'nearY',label:'近处落地 Y',type:'number',default:-170},
    {key:'farSize',label:'远处涟漪尺寸',type:'number',default:8,min:1,max:2048},
    {key:'nearSize',label:'近处涟漪尺寸',type:'number',default:32,min:1,max:2048}
];

function onSpawn(p, ctx) {
    p.data.groundY = ctx.random(ctx.params.farY, ctx.params.nearY);
}

function onUpdate(p, ctx) {
    const y = ctx.screenPosition(p).y;
    if (y <= p.data.groundY) {
        if (!ctx.inRegion(p, ctx.params.rippleEmitter)) {
            p.kill();
            return;
        }
        const span = ctx.params.farY - ctx.params.nearY;
        const depth = span === 0 ? 0 : ctx.clamp((ctx.params.farY - p.data.groundY) / span, 0, 1);
        p.convert(ctx.params.rippleEmitter, {
            size: ctx.lerp(ctx.params.farSize, ctx.params.nearSize, depth),
            velocity: [0, 0]
        });
    }
}
`});
// Ordinary SVG image resource, usable through the same texture entry points.
const RIPPLE_TEXTURE='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><ellipse cx="64" cy="64" rx="58" ry="24" fill="none" stroke="white" stroke-width="3"/></svg>');
export const rainScriptTemplate=rain=>({name:'雨水涟漪（脚本）',rootId:'rain',modules:{rainGround:RAIN_SCRIPT},emitters:[
    {...rain,id:'rain',name:'雨滴',cameraMode:'unfollow',life:[3,3],script:{enabled:true,moduleId:'rainGround',params:{rippleEmitter:'ripples'}},environment:{recycle:false}},
    {id:'ripples',name:'涟漪',rate:0,burst:0,cameraMode:'unfollow',life:[.45,.8],speed:[0,0],rotation:[0,0],spin:[0,0],size:[8,32],
        appearance:{source:RIPPLE_TEXTURE},curves:{size:[[0,.15],[1,1]],alpha:[[0,1],[1,0]],color:[[0,'#b2d6ef']]},lighting:{receive:true,glow:0,illuminate:0}}
]});
