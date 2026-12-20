// Measure particle draw batches on occasional frames. Query results are polled
// only when available; the render path never finishes or waits for the GPU.
export class GpuTimer {
    constructor(gl){this.gl=gl;this.ext=gl.getExtension?.('EXT_disjoint_timer_query_webgl2');this.pending=[];this.frame=null;this.serial=0;this.last=null;this.disjoint=0;this.lost=false;}
    beginFrame(enabled){
        if(this.frame){this.frame.closed=true;this.frame.skipped++;}
        this.poll();this.serial++;this.frame=null;
        if(enabled&&this.ext&&!this.lost&&this.serial%10===1)this.frame={id:this.serial,pending:0,calls:0,skipped:0,ms:0,closed:false};
    }
    measure(callback){
        const frame=this.frame,gl=this.gl,ext=this.ext;
        if(!frame||this.pending.length>=256||gl.getQuery(ext.TIME_ELAPSED_EXT,gl.CURRENT_QUERY)){
            if(frame)frame.skipped++;return callback();
        }
        const query=gl.createQuery();if(!query){frame.skipped++;return callback();}
        frame.calls++;frame.pending++;gl.beginQuery(ext.TIME_ELAPSED_EXT,query);
        try{return callback();}finally{gl.endQuery(ext.TIME_ELAPSED_EXT);this.pending.push({query,frame});}
    }
    endFrame(){if(this.frame){this.frame.closed=true;if(!this.frame.pending)this.last={...this.frame,complete:!this.frame.skipped};}this.frame=null;}
    poll(){
        if(!this.ext||this.lost||!this.pending.length)return;
        const gl=this.gl;
        if(gl.getParameter(this.ext.GPU_DISJOINT_EXT)){
            for(const entry of this.pending)gl.deleteQuery(entry.query);this.pending=[];this.last=null;this.disjoint++;return;
        }
        while(this.pending.length){
            const {query,frame}=this.pending[0];if(!gl.getQueryParameter(query,gl.QUERY_RESULT_AVAILABLE))break;
            frame.ms+=gl.getQueryParameter(query,gl.QUERY_RESULT)/1e6;frame.pending--;gl.deleteQuery(query);this.pending.shift();
            if(frame.closed&&!frame.pending&&(!this.last||frame.id>=this.last.id))this.last={...frame,complete:!frame.skipped};
        }
    }
    inspect(){this.poll();return {supported:Boolean(this.ext),milliseconds:this.last?.ms??null,complete:this.last?.complete??false,calls:this.last?.calls||0,skipped:this.last?.skipped||0,pending:this.pending.length,disjoint:this.disjoint};}
    contextLost(){this.lost=true;this.pending=[];this.last=null;this.frame=null;}
    contextRestored(){this.lost=false;this.ext=this.gl.getExtension('EXT_disjoint_timer_query_webgl2');}
    dispose(){if(!this.lost)for(const {query}of this.pending)this.gl.deleteQuery(query);this.pending=[];this.frame=null;}
}
