/* Timing is generated from core-contracts.json; both pet and library use this clock. */
window.AieyesPetAnimation=(()=>{
  let uniform = false;
  function columns(state){
    const value=Math.trunc(Number(state?.columns));
    return Number.isFinite(value)&&value>0?value:8;
  }
  function rowDurations(row,frames,supplied,frameMs,cols){
    const count=Math.max(1,Math.min(cols,Math.trunc(Number(frames))||1));
    if(uniform)return Array(count).fill(100);
    const values=supplied==null||Array.isArray(supplied)&&!supplied.length?window.AieyesContract.petFrameDurations?.[row]:supplied;
    if(Array.isArray(values)&&values.length===count&&values.every(ms=>Number.isFinite(ms)&&ms>0)&&Number.isFinite(values.reduce((sum,ms)=>sum+ms,0)))return values;
    return Array(count).fill(Number.isFinite(frameMs)&&frameMs>0&&Number.isFinite(frameMs*count)?frameMs:100);
  }
  function durations(state){
    const cols=columns(state);
    return rowDurations(state.row,state.frames,state.frameDurationsMs,state.frameMs,cols);
  }
  function altDurations(state){
    if(state?.altRow==null)return [];
    const cols=columns(state);
    return rowDurations(state.altRow,state.altFrames??state.frames,state.altFrameDurationsMs,state.frameMs,cols);
  }
  function frame(state,elapsed,still=false){
    const row=Math.max(0,Math.min(8,Number(state.row)||0));
    const cols=columns(state);
    if(still)return row*cols;
    const primary=durations(state),alt=altDurations(state);
    const cycle=primary.reduce((n,ms)=>n+ms,0)+alt.reduce((n,ms)=>n+ms,0);
    let time=Math.max(0,Number(elapsed)||0)%cycle;
    for(let index=0;index<primary.length;index++){if(time<primary[index])return row*cols+index;time-=primary[index];}
    if(state?.altRow!=null){
      const altRow=Math.max(0,Math.min(8,Number(state.altRow)||0));
      for(let index=0;index<alt.length;index++){if(time<alt[index])return altRow*cols+index;time-=alt[index];}
    }
    return row*cols;
  }
  function idle(){const timing=window.AieyesContract.petFrameDurations?.[0];return {row:0,frames:timing?.length??6,frameDurationsMs:timing,frameMs:100};}
  return {setUniform:value=>{uniform=!!value;},durations,frame,idle,signature:state=>{const cols=columns(state),alt=altDurations(state);return [state.row,...(cols===8?[]:['c'+cols]),...durations(state),...(alt.length?['a'+state.altRow,...alt]:[])].join(':');}};
})();
