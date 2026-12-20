import {getRegistry} from './registry.js';

// One host frame can contain several independent fixed clocks. Transfers
// between clocks wait until the next host frame, regardless of listener order.
// Manual stepping gets its own frame; rendering never advances this context.
export function acquireStepFrame(runtime){
    const registry=getRegistry(runtime);
    let context=registry.stepFrame;
    if(!context){
        context={version:1,serial:0,current:0,references:0,
            run(callback){if(this.current)return callback();this.current=++this.serial;try{return callback();}finally{this.current=0;}}
        };
        context.before=()=>{
            const token=context.current=++context.serial;
            // Scratch emits BEFORE/AFTER_EXECUTE synchronously. A microtask
            // ends the frame after every AFTER listener, including extensions
            // loaded later, without wrapping Runtime.emit or its block runner.
            Promise.resolve().then(()=>{if(context.current===token)context.current=0;});
        };
        runtime.on?.('BEFORE_EXECUTE',context.before);registry.stepFrame=context;
    }
    context.references++;let released=false;
    return {context,release(){if(released)return;released=true;if(--context.references===0){runtime.off?.('BEFORE_EXECUTE',context.before);if(registry.stepFrame===context)delete registry.stepFrame;}}};
}
