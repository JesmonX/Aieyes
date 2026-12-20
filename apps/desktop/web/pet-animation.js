/* Timing is generated from core-contracts.json; both pet and library use this clock. */
window.AieyesPetAnimation=(()=>{
  let uniform = false;
  function columns(state){
    const value=Math.trunc(Number(state?.columns));
    return Number.isFinite(value)&&value>0?value:8;
  }
  function rowIndex(value){
    const n=Math.trunc(Number(value));
    return Number.isFinite(n)&&n>=0?n:0;
  }
  function rowDurations(row,frames,supplied,frameMs,cols){
    const count=Math.max(1,Math.min(cols,Math.trunc(Number(frames))||1));
    // Keep a long resting pose intact even if a breeze shares the blink cycle.
    const blink=row===0&&((count===2&&supplied?.[0]>=3000)||
      (count>2&&Array.isArray(supplied)&&supplied[0]>=2000&&supplied.includes(110)));
    if(uniform&&!blink)return Array(count).fill(100);
    const values=supplied==null||Array.isArray(supplied)&&!supplied.length?window.AieyesContract.petFrameDurations?.[row]:supplied;
    if(Array.isArray(values)&&values.length===count&&values.every(ms=>Number.isFinite(ms)&&ms>0)&&Number.isFinite(values.reduce((sum,ms)=>sum+ms,0)))return values;
    return Array(count).fill(Number.isFinite(frameMs)&&frameMs>0&&Number.isFinite(frameMs*count)?frameMs:100);
  }
  function durations(state){
    const cols=columns(state);
    return rowDurations(rowIndex(state.row),state.frames,state.frameDurationsMs,state.frameMs,cols);
  }
  function extraSegments(state){
    const cols=columns(state);
    if(Array.isArray(state?.extraRows)&&state.extraRows.length){
      return state.extraRows.map(entry=>{
        const row=rowIndex(entry.row);
        return {row,durations:rowDurations(row,entry.frames??state.frames,entry.frameDurationsMs,state.frameMs,cols)};
      });
    }
    if(state?.altRow!=null){
      const row=rowIndex(state.altRow);
      return [{row,durations:rowDurations(row,state.altFrames??state.frames,state.altFrameDurationsMs,state.frameMs,cols)}];
    }
    return [];
  }
  function frame(state,elapsed,still=false){
    const row=rowIndex(state.row);
    const cols=columns(state);
    if(still)return row*cols;
    const primary=durations(state),extras=extraSegments(state);
    const cycle=primary.reduce((n,ms)=>n+ms,0)+extras.reduce((sum,seg)=>sum+seg.durations.reduce((n,ms)=>n+ms,0),0);
    let time=Math.max(0,Number(elapsed)||0)%cycle;
    for(let index=0;index<primary.length;index++){if(time<primary[index])return row*cols+index;time-=primary[index];}
    for(const seg of extras){
      for(let index=0;index<seg.durations.length;index++){if(time<seg.durations[index])return seg.row*cols+index;time-=seg.durations[index];}
    }
    return row*cols;
  }
  function idle(){const timing=window.AieyesContract.petFrameDurations?.[0];return {row:0,frames:timing?.length??6,frameDurationsMs:timing,frameMs:100};}
  return {
    setUniform:value=>{uniform=!!value;},
    durations,
    extraSegments,
    frame,
    idle,
    signature:state=>{
      const cols=columns(state),extras=extraSegments(state);
      const extraParts=extras.flatMap(seg=>['a'+seg.row,...seg.durations]);
      return [rowIndex(state.row),...(cols===8?[]:['c'+cols]),...durations(state),...extraParts].join(':');
    },
  };
})();
