/* Encode renders, the website pet sheet and provider icons from existing artwork; nothing is generated. */
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {chromium}=require('../../apps/desktop/node_modules/playwright');
const sharp=require('../../apps/desktop/node_modules/sharp');
// The website showcases Digimon Koromon (滚球兽): idle, working (Koromon Tackle), complete, and thinking.
// Each row uses the 192 × 208 body anchor box from the 528 × 256 wide-canvas Digimon spritesheet (6 frames per row).
const DIGIMON_STAGE='1-koromon',PET_COLS=6,PET_ROWS=[['idle',0],['working',7],['complete',4],['thinking',8]],PET_CELL={width:192,height:208};
exports.DIGIMON_STAGE=DIGIMON_STAGE;
exports.PET_COLS=PET_COLS;
exports.PET_ROWS=PET_ROWS;
const root=path.resolve(__dirname,'../..'),work=path.join(root,'.local/website'),out=path.join(root,'apps/website/public');
async function encode(page,buffer,{type='image/webp',row=null}={}){
  const url='data:image/png;base64,'+buffer.toString('base64');
  return Buffer.from(await page.evaluate(async({url,type,row})=>{
    const image=new Image();image.src=url;await image.decode();
    const canvas=document.createElement('canvas');
    canvas.width=row===null?image.width:image.width/8;canvas.height=row===null?image.height:image.height/9;
    const context=canvas.getContext('2d');
    if(row===null)context.drawImage(image,0,0);else context.drawImage(image,0,row*canvas.height,canvas.width,canvas.height,0,0,canvas.width,canvas.height);
    return canvas.toDataURL(type,.9).split(',')[1];
  },{url,type,row}),'base64');
}
exports.encode=encode;
if(require.main===module)(async()=>{
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage();
    if(process.argv.includes('--pet')){
      const zip=path.join(root,'crates/core/assets/digimon-agumon.zip');
      const stageMeta=JSON.parse(execFileSync('python3',['-c','from zipfile import ZipFile; import sys; sys.stdout.buffer.write(ZipFile(sys.argv[1]).read(sys.argv[2]))',zip,`${DIGIMON_STAGE}/stage.json`],{encoding:'utf8'}));
      const sheet=execFileSync('python3',['-c','from zipfile import ZipFile; import sys; sys.stdout.buffer.write(ZipFile(sys.argv[1]).read(sys.argv[2]))',zip,`${DIGIMON_STAGE}/spritesheet.webp`],{maxBuffer:32*1024*1024});
      // Render fixtures and promo scenes read the full wide-canvas Digimon sheet from .local/website.
      fs.mkdirSync(work,{recursive:true});fs.writeFileSync(path.join(work,'pet-sheet.png'),await sharp(sheet).png().toBuffer());
      const {width,height}=await sharp(sheet).metadata();
      const cw=stageMeta.cellWidth,ch=stageMeta.cellHeight,ax=stageMeta.anchorX??0,ay=stageMeta.anchorY??0,aw=stageMeta.anchorWidth??PET_CELL.width,ah=stageMeta.anchorHeight??PET_CELL.height;
      if(aw!==PET_CELL.width||ah!==PET_CELL.height)throw new Error(`Unexpected Digimon anchor ${aw}×${ah}`);
      fs.writeFileSync(path.join(work,'pet-info.json'),JSON.stringify({...stageMeta,width,height}));
      const composites=[];
      for(const [sheetRow,[,srcRow]] of PET_ROWS.entries()){
        for(let col=0;col<PET_COLS;col++){
          const input=await sharp(sheet).extract({left:col*cw+ax,top:srcRow*ch+ay,width:aw,height:ah}).png().toBuffer();
          composites.push({input,left:col*aw,top:sheetRow*ah});
        }
      }
      const target=path.join(out,'pet-spritesheet.webp');
      await sharp({create:{width:aw*PET_COLS,height:ah*PET_ROWS.length,channels:4,background:{r:0,g:0,b:0,alpha:0}}})
        .composite(composites)
        .webp({quality:88,alphaQuality:100,effort:6,smartSubsample:true}).toFile(target);
      await sharp({create:{width:aw*PET_COLS,height:ah*PET_ROWS.length,channels:4,background:{r:0,g:0,b:0,alpha:0}}})
        .composite(composites)
        .png().toFile(path.join(work,'pet-library-sheet.png'));
      console.log('Extracted Digimon Koromon pet rows',PET_ROWS.map(([state,row])=>`${state}:${row}`).join(' '),fs.statSync(target).size,'bytes');
    }else if(process.argv.includes('--providers')){
      // Icons render at 28–32 CSS px; 64 px covers 2× screens. Sources are the app's own provider marks.
      const dir=path.join(out,'providers');
      for(const file of fs.readdirSync(dir).filter(name=>/^provider-.+\.png$/.test(name))){
        await sharp(path.join(dir,file)).resize(64,64,{fit:'contain',background:{r:0,g:0,b:0,alpha:0},kernel:'lanczos3'}).webp({quality:90,alphaQuality:100,effort:6}).toFile(path.join(dir,file.replace(/\.png$/,'.webp')));
      }
      console.log('Encoded provider icons at 64 px');
    }else if(process.argv.includes('--demo')){
      // Click-through states of the website demo. Preserve 2x Retina captures at crisp WebP with alpha for macOS rounded corners.
      const language=process.argv.includes('--language')?process.argv[process.argv.indexOf('--language')+1]:'all';
      for(const locale of ['en','zh-CN'].includes(language)?[language]:['en','zh-CN']){
        const input=path.join(work,'native',locale,'demo'),target=path.join(out,'demo/macos',locale);
        fs.rmSync(target,{recursive:true,force:true});fs.mkdirSync(target,{recursive:true});
        for(const file of fs.readdirSync(input).filter(name=>name.endsWith('.png')).sort()){
          const {width,height}=JSON.parse(fs.readFileSync(path.join(input,file.replace('.png','.json')),'utf8'));
          let img=sharp(path.join(input,file));const size=await img.metadata();
          const maxW=Math.round(width*2),maxH=Math.round(height*2);
          if(size.width>maxW||size.height>maxH)img=img.resize(maxW,maxH,{kernel:'lanczos3'});
          const bytes=await img.webp({quality:86,alphaQuality:100,effort:5}).toBuffer();
          fs.writeFileSync(path.join(target,file.replace('.png','.webp')),bytes);
          console.log('Encoded demo',locale,file,bytes.length,'bytes');
        }
      }
    }else{
      const language=process.argv[process.argv.indexOf('--language')+1]||'all';
      for(const locale of language==='all'||!['en','zh-CN'].includes(language)?['en','zh-CN']:[language]){
        const input=path.join(work,'native',locale),target=path.join(out,'screenshots',locale);fs.mkdirSync(target,{recursive:true});
        for(const file of fs.readdirSync(input).filter(name=>/^macos-(overview|analytics|servers|panel)\.png$/.test(name))){
          const bytes=await sharp(path.join(input,file)).webp({quality:88,alphaQuality:100,effort:5}).toBuffer(),name=file.replace('.png','.webp');
          fs.writeFileSync(path.join(target,name),bytes);
          if(locale==='en')fs.writeFileSync(path.join(out,'screenshots',name),bytes);
          console.log('Encoded',locale,file,bytes.length,'bytes');
        }
      }
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
