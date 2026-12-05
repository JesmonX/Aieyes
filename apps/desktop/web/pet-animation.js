/* Timing is generated from core-contracts.json; both pet and library use this clock. */
window.AieyesPetAnimation=(()=>{
  let uniform = false;
  function columns(state){
    const value=Math.trunc(Number(state?.columns));
    return Number.isFinite(value)&&value>0?value:8;
  }
  function durations(state){
    const cols=columns(state);
    const count=Math.max(1,Math.min(cols,Math.trunc(Number(state.frames))||1));
    if(uniform)return Array(count).fill(100);
    const supplied=state.frameDurationsMs;
    const values=supplied==null||Array.isArray(supplied)&&!supplied.length?window.AieyesContract.petFrameDurations?.[state.row]:supplied;
    if(Array.isArray(values)&&values.length===count&&values.every(ms=>Number.isFinite(ms)&&ms>0)&&Number.isFinite(values.reduce((sum,ms)=>sum+ms,0)))return values;
    return Array(count).fill(Number.isFinite(state.frameMs)&&state.frameMs>0&&Number.isFinite(state.frameMs*count)?state.frameMs:100);
  }
  function frame(state,elapsed,still=false){
    const row=Math.max(0,Math.min(8,Number(state.row)||0));
    const cols=columns(state);
    if(still)return row*cols;
    const timing=durations(state),cycle=timing.reduce((n,ms)=>n+ms,0);
    let time=Math.max(0,Number(elapsed)||0)%cycle;
    for(let index=0;index<timing.length;index++){if(time<timing[index])return row*cols+index;time-=timing[index];}
    return row*cols;
  }
  function idle(){const timing=window.AieyesContract.petFrameDurations?.[0];return {row:0,frames:timing?.length??6,frameDurationsMs:timing,frameMs:100};}
  return {setUniform:value=>{uniform=!!value;},durations,frame,idle,signature:state=>{const cols=columns(state);return [state.row,...(cols===8?[]:['c'+cols]),...durations(state)].join(':');}};
})();
