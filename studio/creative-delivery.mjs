import { createHash, randomUUID } from 'node:crypto';
import { constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { assertWritable, resolveWorkDir } from '../scripts/engine.mjs';
import { acquireOutputLock } from '../scripts/file-lock.mjs';
import { freezeNativeDesign, isDesignFreeze, projectNativeDesign, saveDesignProvenance } from '../scripts/html-native-design.mjs';
import { auditNativeHandoff } from '../scripts/interaction-lint.mjs';
import { readRp } from '../scripts/rp-read.mjs';
import { importToStudioDocument } from './document.mjs';
import { exportStudioDocumentToRp, unsupportedNativeDesignEntries } from './export-rp.mjs';

const fail=(code,message,more={})=>{throw Object.assign(Error(message),{code,...more});};
const exists=path=>!!lstatSync(path,{throwIfNoEntry:false});
const data=(path,value)=>writeFileSync(path,JSON.stringify(value,null,2)+'\n','utf8');
const structure=result=>Object.fromEntries(['unparseable','danglingRefs','problems'].map(key=>[key,result.report.summary[key]]));

export function assertDesignGenerationArguments(args) {
  for (const key of ['source','sourcePath','rp1','spec','recipe','template','baseRp','program','programs','sharedRoutines','prefer','resolutions','variants','fitCanvas']) {
    if (args[key]!==undefined) fail('E_DESIGN_INPUT_CONFLICT','design 与 '+key+' 不能同时使用。对已有工程走 Studio 局部编辑或原生同步，不重新导出 HTML 覆盖。');
  }
  if(args.overwrite&&args.design?.mode==='inline-compat')fail('E_DESIGN_REPLACE','内联兼容模式不覆盖旧文件；请使用冻结稿映射。');
  if(args.autoHeal)fail('E_DESIGN_INPUT_CONFLICT','设计投影不自动改写已测量构图。');
}

function checkedOutput(requested,dir) {
  if(requested==='auto'){
    for(let i=1;;i++){
      const cand=join(dir,i===1?'design.rp':'design-v'+i+'.rp');
      if(!destinations(cand).some(exists))return cand;
    }
  }
  if(typeof requested!=='string'||extname(requested).toLowerCase()!=='.rp')fail('E_DESIGN_OUTPUT','需要新的 .rp 输出路径。');
  return resolve(dir,requested);
}

const destinations=output=>[output,output+'.source',output+'.baseline.json',output.slice(0,-3)+'.compatibility-report.json',output+'.effects'];
const eventName = (name,type) => ({
  click:'OnClick','double-click':'OnDoubleClick',dblclick:'OnDoubleClick',load:'OnLoad',
  change:['radio','checkbox'].includes(type)?'OnSelectedChange':['combobox','listbox'].includes(type)?'OnSelectionChange':'OnTextChange',
  textchange:'OnTextChange',selectedchange:'OnSelectedChange',selectionchange:'OnSelectionChange',keyup:'OnKeyUp',keydown:'OnKeyDown',
  mouseenter:'OnMouseEnter',mouseleave:'OnMouseLeave','item-load':'OnItemLoad',itemload:'OnItemLoad',
})[name]??(name.startsWith('On')?name:'On'+name.replace(/(?:^|[-_])(\w)/g,(_,c)=>c.toUpperCase()));

export function requireDesignNativeExport(artifact, design, staticCopy=[], mode='strict') {
  if(!['strict','report','off'].includes(mode))fail('E_NATIVE_HANDOFF_MODE','nativeHandoff 仅接受 off / report / strict');
  const {report,buildResult}=artifact;
  if(!artifact.threeZerosPassed || buildResult.eventCoverage?.declared!==buildResult.eventCoverage?.materialized)
    fail('E_DESIGN_NATIVE_STRUCTURE','原生结构或事件覆盖未通过。');
  const lost=unsupportedNativeDesignEntries(report.entries);
  if (lost.length)fail('E_DESIGN_NATIVE_COMPATIBILITY','混合设计不能保真导出这些原生能力；请改成受支持的原生声明或使用完整 RP/1。',{findings:lost});
  const missingVector=design.pages.flatMap(({id:pageId,projected})=>projected
    .filter(({id})=>!report.vectorAlignment.items.some(item=>item.pageId===pageId&&item.nodeId===id&&item.preserved))
    .map(({id})=>pageId+'/'+id));
  if(missingVector.length)fail('E_DESIGN_NATIVE_VECTOR','声明的可编辑矢量未在二进制中读回：'+missingVector.join(', '));
  const native=readRp(readFileSync(artifact.outRpPath),{path:artifact.outRpPath,includeLayout:true,includeMasterWidgets:true,includeUsage:true,full:true});
  const handoff=mode==='off'?{status:'not-run',mode}:auditNativeHandoff(native);
  if(mode==='strict'&&handoff.status!=='passed')fail('E_DESIGN_NATIVE_HANDOFF','交互内需要可读的具名分支和原生动作。',{findings:handoff.findings});
  const widgetScope = new Map(buildResult.sourceMap.map(s=>[s.id,s.native||[]]));
  const wantType={repeater:'Repeater','dynamic-panel':'DynamicPanel',input:'TextBox',textarea:'TextArea',checkbox:'Checkbox',radio:'RadioButton',
    combobox:'ComboBox',listbox:'ListBox',table:'Table'};
  const all=new Map([...native.pages.flatMap(p=>p.widgets.map(w=>[p.record+':'+w.id,w])),
    ...native.containedWidgets.map(w=>[w.record+':'+w.id,w])]);
  const bound=scope=>(widgetScope.get(scope)??[]).map(loc=>all.get(loc.record+':'+loc.id)).filter(Boolean);
  const normalize=text=>text.replace(/\r\n?/g,'\n');
  for(const {scope,text} of staticCopy){
    if(!bound(scope).some(w=>typeof w.text==='string'&&normalize(w.text)===normalize(text)))
      fail('E_DESIGN_TEXT_LOSS','原生文字与冻结稿不一致 '+scope);
  }
  const observed=[];
  for (const p of design.pages) {
    const page=native.pages.find(entry=>entry.name===p.pageName);
    if (!page)fail('E_DESIGN_NATIVE_PAGE','原生文件缺少页面 '+p.pageName);
    for(const s of [...p.nativeSlots,...(p.nativeRowControls??[])]){
      const ownerName=p.nativeSlots.find(owner=>owner.id===s.owner)?.name;
      const withinOwner=w=>!s.owner||w.container?.includes(ownerName+'(行模板)');
      const w=[...bound(s.scope??p.id+'/'+s.id),...(!s.owner?page.widgets.filter(w=>w.name===s.name):[])]
        .filter(withinOwner)
        .find(w=>w.type.toLowerCase()===wantType[s.type]?.toLowerCase());
      if(!w)fail('E_DESIGN_NATIVE_WIDGET','无法在 .rp 中读回原生 '+s.type+'：'+p.id+'/'+s.id);
      const rows=w.raw?.Data?.body?.rows;
      if(s.expectedBounds&&Object.keys(s.expectedBounds).some(k=>!Number.isFinite(w[k])||Math.abs(w[k]-s.expectedBounds[k])>1))
        fail('E_DESIGN_NATIVE_GEOMETRY','原生控件位置或尺寸偏离冻结构图：'+p.id+'/'+s.id);
      if(s.type==='repeater'&&(!Array.isArray(rows)||rows.length!==s.rowCount||!w.raw?.BaseDiagram?.ref))
        fail('E_DESIGN_NATIVE_DATA','中继器原生行或模板与源稿不一致：'+p.id+'/'+s.id);
      if(s.type==='table'&&(w.raw.rows!==s.rowCount || w.raw.columns!==s.columnCount
        || w.raw.cells?.length!==s.rowCount*s.columnCount))
        fail('E_DESIGN_NATIVE_DATA','原生表格行列与源稿不一致：'+p.id+'/'+s.id);
      if(s.pageSize!==undefined&&w.raw?.RepeaterStyle?.body?.PropList?.find(p=>p.DOAName===0xC0000000+1208)?.Value!==s.pageSize)
        fail('E_DESIGN_NATIVE_DATA','中继器原生每页行数与首屏不一致 '+p.id+'/'+s.id);
      observed.push({page:p.id,id:s.id,name:w.name,type:w.type,...(s.owner?{owner:s.owner}:{}),
        ...(s.type==='table'?{rowCount:w.raw.rows,columnCount:w.raw.columns}:rows?{rowCount:rows.length}: {})});
    }
    for(const e of p.declaredEvents){
      const owners=e.pageLevel?[page]:[...bound(e.scope??p.id+'/'+e.id),...page.widgets.filter(w=>w.name===e.name)];
      const ix=owners.flatMap(w=>w.interactions??[]).find(ix=>ix.event===eventName(e.event,e.type)&&ix.cases?.some(c=>c.actions?.length));
      if(!ix)fail('E_DESIGN_NATIVE_EVENT','声明的 '+e.event+' 未从 .rp 读回：'+p.id+'/'+e.id);
    }
  }
  return {handoff,observedSlots:observed,verifiedStaticTextCount:staticCopy.length};
}

export async function generateCreativeDesign(args,{beforePublish,preview}={}) {
  let stage='design-input',staged=null,unlock;
  const created=[],displaced=[];
  try {
    assertDesignGenerationArguments(args);
    const dir=resolveWorkDir(args.cwd??args.projectDir);
    const output=checkedOutput(args.output,dir);
    const [rp,outSource,outBaseline,outReport,outEffects]=destinations(output);
    for(const p of [rp,outSource,outBaseline,outReport,outEffects])assertWritable(p);
    unlock=acquireOutputLock(output);
    const unoccupied=()=>{
      const owned=destinations(output).filter(exists);
      if(!owned.length)return;
      if(args.overwrite) {
        // Replace only a complete generated bundle whose .rp is unchanged.
        // Never recursively consume unrelated directories or edited Axure files.
        try {
          const base=JSON.parse(readFileSync(outBaseline,'utf8'));
          if(lstatSync(rp).isFile()&&lstatSync(outSource).isDirectory()&&lstatSync(outReport).isFile()
            &&lstatSync(join(outSource,'design-projection.json')).isFile()
            && (!exists(outEffects)||lstatSync(outEffects).isDirectory())
            &&createHash('sha256').update(readFileSync(rp)).digest('hex')===base.rpSha256)return;
        }catch{}
      }
      fail('E_DESIGN_REPLACE','输出已存在；仅支持显式覆盖未修改的、完整的设计生成包：'+output);
    };
    unoccupied();
    if(isDesignFreeze(args.design)){
      stage='design-freeze';
      const frozen=await freezeNativeDesign(args.design,{cwd:dir,draftPrefix:output});
      beforePublish?.();
      return {...frozen,requestedOutput:output,next:{...frozen.next,build:{tool:'generate_prototype',
        arguments:{output,design:{draft:frozen.draft,mapping:{}}},note:'Fill an explicit mapping; leave empty only for a static design without required native behavior.'}}};
    }
    staged=mkdtempSync(join(dirname(output),'.zee-design-'));
    const artifact=join(staged,basename(output));
    const projectDir=join(staged,'canvas');
    stage='design-projection';
    const projected=await projectNativeDesign(args.design,{cwd:dir,assetsDir:join(projectDir,'assets')});
    const doc=importToStudioDocument(projected.spec,{documentId:'design-'+randomUUID(),projectDir,baseDir:projectDir});
    saveDesignProvenance(projectDir,projected.provenance);
    stage='native-export';
    const exp=await exportStudioDocumentToRp(doc,{projectDir,outRpPath:artifact});
    const checked=requireDesignNativeExport(exp,projected.report,projected.staticCopy,args.nativeHandoff);
    if (args.strictAudit && (projected.report.pages.some(p=>p.warnings.length||p.scriptsIgnored||p.behaviorReport.dropped)
      || exp.report.compatibilityCounts.unsupported || exp.report.compatibilityCounts['rasterized-effect']))
      fail('E_DESIGN_VISUAL_COMPATIBILITY','strictAudit 拒绝未完全支持的浏览器外观或行为。',{findings:projected.report.pages.map(p=>({page:p.id,warnings:p.warnings,scriptsIgnored:p.scriptsIgnored,ignoredBehaviors:p.behaviorReport.dropped}))});
    const baseline=JSON.parse(readFileSync(artifact+'.baseline.json','utf8'));
    let review=null,images=[];
    if (preview) {
      stage='browser-verification';
      const {mcpImages,...result}=await preview({rp:artifact,source:exp.studioSourcePath,directory:staged,
        firstPage:projected.report.pages[0]});
      review=result;
      images=mcpImages??[];
    }
    if(args.overwrite&&exists(output)&&args.verify&&review?.status!=='completed')
      fail('E_DESIGN_VERIFICATION','新版本未通过请求的浏览器验证，已保留旧版本。');
    stage='output';
    beforePublish?.();
    unoccupied();
    const outputSource=join(outSource,basename(exp.studioSourcePath));
    const mapValue=v=>Array.isArray(v)?v.map(mapValue):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,item])=>[k,mapValue(item)])):
      typeof v==='string'&&v.startsWith(artifact)?output+v.slice(artifact.length):v;
    const mappedReview=mapValue(review);
    data(artifact+'.baseline.json',{...mapValue(baseline),outputRp:output,sourcePath:join(outSource,basename(exp.sourcePath))});
    data(exp.reportPath,mapValue(exp.report));
    const projectionReport=join(artifact+'.source','design-projection.json');
    data(projectionReport,{...projected.report,native:checked});
    const copyDirStrict=(src,dst)=>{
      mkdirSync(dst,{recursive:true});
      for(const entry of readdirSync(src,{withFileTypes:true})){
        const from=join(src,entry.name),to=join(dst,entry.name);
        if(entry.isDirectory())copyDirStrict(from,to);
        else if(entry.isFile())copyFileSync(from,to,constants.COPYFILE_EXCL);
      }
    };
    const publishDir=(src,dst)=>{
      mkdirSync(dst);
      created.push(dst);
      for(const entry of readdirSync(src,{withFileTypes:true})){
        const from=join(src,entry.name),to=join(dst,entry.name);
        if(entry.isDirectory())copyDirStrict(from,to);
        else if(entry.isFile())copyFileSync(from,to,constants.COPYFILE_EXCL);
      }
    };
    const publishFile=(src,dst)=>{
      copyFileSync(src,dst,constants.COPYFILE_EXCL);
      created.push(dst);
    };
    if(args.overwrite) {
      const backup=join(staged,'previous');mkdirSync(backup);
      for(const dest of destinations(output).filter(exists)) {
        const saved=join(backup,basename(dest));renameSync(dest,saved);displaced.push([saved,dest]);
      }
    }
    publishDir(artifact+'.source',outSource);
    if(exists(artifact+'.effects'))publishDir(artifact+'.effects',outEffects);
    publishFile(exp.reportPath,outReport);
    publishFile(artifact+'.baseline.json',outBaseline);
    publishFile(artifact,output);
    const previousBundle=displaced.length ? output+'.previous-'+randomUUID() : null;
    // Sidecars may hold human notes or other files unknown to the generator.
    // Preserve the *whole* previous bundle on a successful replacement.
    if(previousBundle)renameSync(join(staged,'previous'),previousBundle);
    const failed=Boolean(args.verify&&review?.status!=='completed');
    return {
      status:failed?'failed':'completed', stage:failed?'browser-verification':'output',output,source:outputSource,baseline:outBaseline,
      sha256: baseline.rpSha256,structure:structure(exp),route:'html-native-design',...(previousBundle?{previousBundle}:{}),
      designProjection:{...projected.report,report:join(outSource,basename(projectionReport))},
      editorHandoff:{...checked.handoff,nativeSlots:checked.observedSlots,officialEditorNotRun:true},
      verification:{structure:true,browserLoaded:review?.verification?.browserLoaded===true,preview:!failed&&args.verify===true&&review?.verification?.behaviorVerified===true&&review.total>0,
        axureOpened:false,guiEdited:false,saveReopened:false},
      compatibilityReport:outReport,
      ...(review? {behaviorVerification:mappedReview}:{}),
      ...(images.length?{mcpImages:images}:{}),
      nextActions:[{tool:'studio_open_project',arguments:{sourcePath:outputSource,projectDir:'<新建 Studio 项目目录>'}},
        {tool:'verify_prototype',arguments:{rp:output,engine:'studio-html'}},{tool:'gui_roundtrip',arguments:{source:output,output:'auto'}}],
    };
  } catch(error){
    for(const path of created.reverse())rmSync(path,{recursive:true,force:true});
    for(const [saved,dest] of displaced.reverse())renameSync(saved,dest);
    return {status:'failed',stage,code:error.code??'E_DESIGN_DELIVERY',message:error.message,
      diagnostics:error.diagnostics??[{code:error.code??'E_DESIGN_DELIVERY',message:error.message,pointer:'/design',...(error.findings?{findings:error.findings}:{})}]};
  } finally {
    if(staged)rmSync(staged,{recursive:true,force:true});
    unlock?.();
  }
}
