/* global Scans, Review */
const $ = id => document.getElementById(id);
const val = id => $(id).value.trim();
const set = (id,text) => { $(id).textContent = text; };
const show = (id,visible) => { $(id).hidden = !visible; };
const bind = (id,handler) => { $(id).onclick = handler; };
function element(tag,text,className='') {
  const el = document.createElement(tag);
  el.textContent = text;
  el.className = className;
  return el;
}
function notice(text='') {
  set('notice',text);
  show('notice',!!text);
  if (text) $('notice').scrollIntoView({block:'center'});
}
function screen(id) {
  const titles = {setup:'建立批改作業',proof:'核對作文原文',results:'學生作文回饋'};
  Object.keys(titles).forEach((name,index) => {
    show(name,id===name);
    const step = $('steps').children[index];
    if (id===name) step.setAttribute('aria-current','step');
    else step.removeAttribute('aria-current');
  });
  notice();
  set('title',titles[id]);
  $('title').focus({preventScroll:true});
  window.scrollTo(0,0);
}
function select(id,value) {
  for (const button of $(id).children) button.setAttribute('aria-pressed',button.dataset.value===value);
}
function toggle(id,fn) {
  $(id).onclick = e => {
    const value = e.target.closest('button')?.dataset.value;
    if (value) { select(id,value); fn(value); }
  };
}
function panel(id,value) {
  select(id,value);
  for (const btn of $(id).children) $(btn.dataset.value).classList.toggle('off',btn.dataset.value!==value);
}
for (const id of ['proofTabs','reviewTabs']) toggle(id,value=>panel(id,value));
let pictureUrl = '', file, pictureMode=false, pdfMode=false;
let scans, currentPage, zoom, task, assignment, original, draft, version, editing;
const historyStack = [];
function choosePicture(image) {
  if (pictureUrl) URL.revokeObjectURL(pictureUrl);
  pictureUrl='';
  for (const id of ['thumb','large','resultImg']) $(id).removeAttribute('src');
  set('imageName','');
  show('preview',false);
  show('imageZone',true);
  if (!image) { $('topicImage').value=''; return; }
  if (!['image/png','image/jpeg','image/webp'].includes(image.type)) {
    notice('請選擇 JPG、PNG 或 WebP 圖片。');
    return;
  }
  notice();
  pictureUrl=URL.createObjectURL(image);
  $('thumb').src=pictureUrl;
  set('imageName',image.name);
  show('preview',true);
  show('imageZone',false);
}
$('thumb').onerror=()=>{ choosePicture(null); notice('無法讀取題目圖片，請重新選擇。'); };
$('topicImage').onchange=e=>choosePicture(e.target.files[0]);
bind('removeImage',()=>choosePicture(null));
for (const button of document.querySelectorAll('.imageButton')) {
  button.onclick=()=>{ $('large').src=pictureUrl; $('lightbox').showModal(); };
}
function choosePdf(pdf) {
  notice();
  file=null;
  if (pdf && !/\.pdf$/i.test(pdf.name) && pdf.type!=='application/pdf') notice('請選擇 PDF 格式的檔案。');
  else file=pdf;
  set('fileName',file ? file.name+' · '+(file.size/1048576).toFixed(2)+' MB' : '支援多頁與自動轉正');
  show('removePdf',!!file);
  $('pdfFile').value='';
}
$('pdfFile').onchange=e=>choosePdf(e.target.files[0]);
$('dropZone').ondragover=e=>e.preventDefault();
$('dropZone').ondrop=e=>{ e.preventDefault(); choosePdf(e.dataTransfer.files[0]); };
bind('removePdf',()=>choosePdf(null));
toggle('promptMode',value=>{
  notice();
  pictureMode=value==='image';
  show('textPrompt',!pictureMode);
  show('imagePrompt',pictureMode);
  $('topic').required=!pictureMode;
});
function source(value) {
  notice();
  pdfMode=value==='pdf';
  show('pastePanel',!pdfMode);
  show('wordCount',!pdfMode);
  show('pdfPanel',pdfMode);
  $('pastedEssay').required=!pdfMode;
  set('startButton',pdfMode?'讀取 PDF 並核對 →':'開始批改 →');
}
toggle('sourceMode',source);
$('pastedEssay').oninput=()=>set('wordCount',Review.words(val('pastedEssay')).length+' 字');
$('target').oninput=()=>set('threshold','少於 '+Math.max(3,Math.ceil(Number(val('target'))/4))+' 個英文單字時，只校對並暫停估分。');
$('level').onchange=()=>{
  $('target').value={junior:80,senior:120,college:170}[val('level')];
  $('target').oninput();
};
$('target').oninput();

// Only the current operation can commit its result. Cancellation also stops the OCR worker.
async function run(label,work,done,timeout=180000) {
  if (task) return;
  const controller=new AbortController();
  const job={signal:controller.signal, status:msg=>{ if (task===job) set('progress',msg); },
    fail:msg=>controller.abort(Error(msg))};
  task=job;
  notice();
  job.status(label);
  $('busy').showModal();
  const timer=setTimeout(()=>job.fail('處理逾時，請重試或改用貼上文字。'),timeout);
  $('cancel').onclick=()=>controller.abort();
  $('busy').oncancel=e=>{e.preventDefault();controller.abort();};
  const stopped=new Promise((_,reject)=>job.signal.addEventListener('abort',()=>reject(job.signal.reason),{once:true}));
  try {
    const result=await Promise.race([work(job),stopped]);
    job.signal.throwIfAborted();
    done(result);
  } catch (e) {
    if (job.loading) job.loading.destroy().catch(()=>{});
    const messages={AbortError:'已取消處理。',PasswordException:'請先解除 PDF 密碼再上傳。',InvalidPDFException:'PDF 內容損毀，請重新選擇。'};
    notice(messages[e.name] || (/[\u3400-\u9fff]/.test(e.message)?e.message:'無法完成處理，請檢查網路或改用貼上文字。'));
  } finally {
    clearTimeout(timer);
    task=null;
    job.worker?.terminate();
    $('busy').close();
  }
}
function releaseScans() {
  scans?.doc.destroy().catch(()=>{});
  scans=null;
  $('sheet').replaceChildren();
  $('pages').replaceChildren();
  $('pageText').value='';
}
$('setup').onsubmit=e=>{
  e.preventDefault();
  if (pictureMode && !pictureUrl) return notice('請上傳看圖寫作的題目圖片。');
  if (!pictureMode && !val('topic')) return notice('請輸入作文題目。');
  if (pdfMode && !file) return notice('請選擇學生作文 PDF。');
  if (!pdfMode && !val('pastedEssay')) return notice('請貼上學生英文作文。');
  assignment={
    topic:pictureMode?'看圖寫作 · '+$('imageName').textContent:val('topic'),
    description:pictureMode?val('topicImageDescription'):'',
    level:$('level').selectedOptions[0].textContent,
    max:Number(val('maxScore')),target:Number(val('target')),
    student:['className','seat','student'].map(id=>val(id)).filter(Boolean).join(' · ')
  };
  if (!pdfMode) return start(val('pastedEssay'),'直接貼上');
  run('正在讀取 PDF',job=>Scans.read(file,job),result=>{
    scans=result;
    screen('proof');
    viewPage(0);
  },600000);
};
const weak = p => (p.confidence!==null && p.confidence<70) || Review.noisy(p.text);
function proofCounts() {
  const list=scans.pages;
  const low=list.filter(weak).map(p=>p.number);
  const page=list[currentPage];
  $('pages').options[currentPage].text='第 '+page.number+' 頁'+(weak(page)?' · 請核對':'');
  set('proofNote','共 '+Review.words(list.map(p=>p.text).join(' ')).length+' 字'+(low.length?' · 請特別核對第 '+low.join('、')+' 頁':''));
}
function previewCanvas() {
  const page=scans.pages[currentPage];
  const index=currentPage;
  const angle=page.angle;
  const doc=scans.doc;
  set('sheet','讀取中…');
  Scans.render(doc,page.number,angle).then(canvas=>{
    if (doc!==scans?.doc || index!==currentPage || angle!==page.angle) return;
    canvas.style.width=zoom+'%';
    $('sheet').replaceChildren(canvas);
  }).catch(()=>{if (doc===scans?.doc) set('sheet','無法顯示本頁，請重新讀取 PDF。');});
}
function viewPage(index) {
  currentPage=index;
  const p=scans.pages[index];
  zoom=100;
  set('zoom','100%');
  $('pages').replaceChildren(...scans.pages.map((page,i)=>new Option('第 '+page.number+' 頁'+(weak(page)?' · 請核對':''),i)));
  $('pages').value=index;
  $('prev').disabled=index===0;
  $('next').disabled=index===scans.pages.length-1;
  $('pageText').value=p.text;
  set('confidence',(p.confidence===null?'直接擷取 PDF 文字':'辨識信心 '+p.confidence+'%')+' · 轉向 '+p.angle+'°'+(weak(p)?' · 辨識可能有誤，請核對本頁。':''));
  proofCounts();
  previewCanvas();
  panel('proofTabs','scan');
}
$('pageText').oninput=e=>{scans.pages[currentPage].text=e.target.value;proofCounts();};
$('pages').onchange=e=>viewPage(Number(e.target.value));
bind('prev',()=>viewPage(currentPage-1));
bind('next',()=>viewPage(currentPage+1));
for (const id of ['plus','minus']) bind(id,()=>{
  zoom=Math.min(300,Math.max(50,zoom+(id==='plus'?25:-25)));
  set('zoom',zoom+'%');
  const canvas=$('sheet').querySelector('canvas');
  if (canvas) canvas.style.width=zoom+'%';
});
bind('rotate',()=>{
  const p=scans.pages[currentPage];
  p.angle=(p.angle+90)%360;
  viewPage(currentPage);
});
bind('retry',()=>{
  const page=scans.pages[currentPage];
  if (page.text && !window.confirm('重新辨識會取代本頁文字，確定繼續？')) return;
  run('準備重新辨識',job=>Scans.recognize(scans.doc,page.number,job,page.angle),result=>{
    scans.pages[currentPage]=result;
    viewPage(currentPage);
  });
});
bind('back',()=>{releaseScans();screen('setup');});
bind('confirm',()=>{
  const text=scans.pages.map(p=>p.text.trim()).filter(Boolean).join('\n\n');
  if (!text) return notice('請補上辨識文字，或返回設定直接貼上。');
  const rotations=scans.pages.filter(p=>p.angle).map(p=>'第 '+p.number+' 頁 '+p.angle+'°');
  start(text,'PDF 已核對 · '+scans.pages.length+' 頁'+(rotations.length?' · '+rotations.join('、'):''));
  releaseScans();
});
function analyse(text,extra=[],source='本機校對') {
  return {text,issues:Review.analyse(text,extra),source};
}
function start(text,source) {
  original=analyse(text);
  draft=null;
  version='original';
  assignment.source=source;
  $('grade').max=assignment.max;
  $('grade').placeholder='0 至 '+assignment.max+' 分';
  set('meta',assignment.level+' · 滿分 '+assignment.max+' 分 · 建議 '+assignment.target+' 字 · '+source);
  set('prompt',assignment.topic);
  set('description',assignment.description);
  set('studentInfo',assignment.student);
  show('picture',pictureMode);
  if (pictureMode) $('resultImg').src=pictureUrl;
  screen('results');
  panel('reviewTabs','essay');
  redraw();
}
const active = () => version==='draft'?draft:original;
const evaluate = () => Review.evaluate(original.text,original.issues,assignment.target,assignment.max);
function summarize(score) {
  return score.count+' 字 · 約 '+score.sentences+' 句 · '+score.paragraphs+' 段 · '+score.errors+' 處待檢查 · '+original.source;
}
function updateScore() {
  const score=evaluate();
  set('scoreRange',score.range?score.range+' / '+assignment.max:'暫不估分');
  set('scoreReason',score.reason || '切題性由教師確認');
  set('summary',summarize(score));
  const strengths=[];
  if (!score.reason) {
    if (score.count>=assignment.target) strengths.push('達到建議篇幅');
    if (score.paragraphs>=2) strengths.push('有分段呈現想法');
    if (!score.errors) strengths.push('本次校對未標出明確語言錯誤');
  }
  set('strength',strengths.length ? strengths.join('，')+'。':'');
  $('advice').replaceChildren(...score.advice.map(t=>element('li',t)));
}
function lockEdit(value) {
  editing=value;
  for (const id of ['copyButton','print','cloudCheck','edit','filter']) $(id).disabled=value;
  for (const btn of $('versions').children) btn.disabled=value;
  $('undo').disabled=value || !historyStack.length;
  show('editor',value);
  show('annotatedEssay',!value);
  $('issueList').inert=value;
}
function redraw() {
  notice();
  set('outputStatus','');
  lockEdit(false);
  select('versions',version);
  const data=active();
  set('stats',Review.words(data.text).length+' 字 · '+data.source);
  set('feedback',version==='original'?'套用訂正會更新修訂稿，原稿文字會保留。':'正在檢視修訂稿。參考分數依學生原稿計算。');
  updateScore();
  drawIssues();
}
function focusIssue(id,pane) {
  panel('reviewTabs',pane);
  for (const el of document.querySelectorAll('.selected')) el.classList.remove('selected');
  for (const prefix of ['mark','card']) $(prefix+id).classList.add('selected');
  const target=$((pane==='issues'?'card':'mark')+id);
  target.focus({preventScroll:true});
  target.scrollIntoView({block:'center',behavior:'smooth'});
}
function action(title,fn) {
  const b=element('button',title);
  b.onclick=fn;
  return b;
}
function drawIssues() {
  const {text,issues}=active();
  const essay=$('annotatedEssay'), list=$('issueList');
  essay.replaceChildren();
  list.replaceChildren();
  let cursor=0;
  issues.forEach((item,id)=>{
    if (val('filter') && val('filter')!==item.category) return;
    const {offset,original:token,category,replacement,message}=item;
    essay.append(text.slice(cursor,offset));
    const mark=action(token || '▴',()=>focusIssue(id,'issues'));
    mark.className='mark '+category;
    mark.title=message;
    mark.id='mark'+id;
    essay.append(mark);
    cursor=offset+token.length;
    const card=element('div','','card '+category);
    card.id='card'+id;
    card.tabIndex=-1;
    const jump=action('「'+(token||'插入處')+'」 · '+Review.categories[category],()=>focusIssue(id,'essay'));
    jump.className='jump';
    card.append(jump,element('p',message));
    if (typeof replacement==='string' && replacement!==token) {
      card.append(element('p',replacement?'建議改為「'+replacement+'」':'建議刪除此處','fix'),
        action('套用訂正',()=>applyIssue(item)));
    }
    card.append(action('忽略建議',()=>{
      remember();
      active().issues=issues.filter(i=>i!==item);
      redraw();
    }));
    list.append(card);
  });
  essay.append(text.slice(cursor));
  if (!list.childElementCount) list.append(element('p',issues.length?'目前分類沒有建議。':'目前沒有標記項目，請再確認內容與語意。'));
}
for (const [key,name] of Object.entries(Review.categories)) $('filter').add(new Option(name,key));
$('filter').onchange=drawIssues;
function remember() {
  historyStack.push({original:{...original},draft:draft && {...draft},version});
  if (historyStack.length>30) historyStack.shift();
}
bind('undo',()=>{
  ({original,draft,version}=historyStack.pop());
  redraw();
});
toggle('versions',value=>{
  if (value==='draft' && !draft) draft={...original};
  version=value;
  redraw();
});
function applyIssue(item) {
  const data=active();
  if (version==='original' && draft && draft.text!==original.text) {
    version='draft';
    redraw();
    set('feedback','已有修訂內容，請在修訂稿選取建議，避免覆寫先前修改。');
    return;
  }
  remember();
  const {offset,original:token,replacement}=item;
  const next=data.text.slice(0,offset)+replacement+data.text.slice(offset+token.length);
  const delta=replacement.length-token.length;
  // Keep remaining findings aligned with the same text, including cloud suggestions.
  draft={text:next,source:data.source.includes('修訂') ? data.source : data.source+'（已修訂）',
    issues:data.issues.filter(i=>i!==item).map(i=>i.offset>offset?{...i,offset:i.offset+delta}:i)};
  version='draft';
  redraw();
}
bind('edit',()=>{
  version='draft';
  draft ||= {...original};
  redraw();
  panel('reviewTabs','essay');
  lockEdit(true);
  $('draftText').value=draft.text;
  $('draftText').focus();
  set('feedback','編輯中，請重新分析或取消編輯，再複製或列印。');
});
bind('discard',redraw);
bind('reanalyzeButton',()=>{
  if (!val('draftText')) return notice('請保留作文內容。');
  remember();
  draft=analyse(val('draftText'));
  redraw();
});
bind('cloudCheck',()=>{
  const {text}=active();
  if (new TextEncoder().encode(text).length>20000) return notice('超過雲端單次校對上限，已保留目前結果。');
  run('正在校對本稿',async job=>{
    try {
      const response=await fetch('https://api.languagetool.org/v2/check',{
        method:'POST',signal:job.signal,body:new URLSearchParams({text,language:'en-US'})
      });
      if (!response.ok) throw Error();
      const {matches}=await response.json();
      return analyse(text,Review.cloud(text,matches),'本機及雲端校對');
    } catch {
      throw Error('雲端校對暫時無法使用，已保留原有結果。');
    }
  },data=>{
    remember();
    if (version==='original') original=data;
    else draft=data;
    redraw();
  },15000);
});
function report() {
  const output=$('report');
  output.replaceChildren();
  if (editing || !original || task || !$('grade').checkValidity()) {
    set('report','請先完成分析，並確認核定分數在範圍內。');
    return false;
  }
  const score=evaluate();
  const lines=[];
  function add(tag,text) {
    if (!text) return;
    output.append(element(tag,text));
    lines.push(text);
  }
  add('h1','EssayLens ｜ 英文作文批改回饋');
  add('p',assignment.student);
  add('p',$('meta').textContent);
  add('h2',assignment.topic);
  add('p',assignment.description);
  if (pictureMode) {
    const img=element('img','');
    img.src=pictureUrl;
    output.append(img);
  }
  add('h2','教師核定 '+(val('grade')?val('grade')+' / '+assignment.max:'尚未核定')+'　·　切題性 '+val('relevance'));
  add('p',val('comment'));
  add('h2','原稿參考分數 '+(score.range?score.range+' / '+assignment.max:'暫不估分'));
  add('p',summarize(score));
  add('p',$('strength').textContent);
  add('p',score.advice.join(' '));
  for (const [title,data] of [['學生原稿',original],['修訂稿',draft]]) {
    if (!data || (data===draft && data.text===original.text && data.issues===original.issues)) continue;
    add('h2',title+' · '+data.source);
    add('p',data.text);
    if (!data.issues.length) add('p','目前沒有標記項目。');
    data.issues.forEach((i,n)=>add('p',(n+1)+'. '+Review.categories[i.category]+'「'+(i.original||'插入處')+'」 '+i.message+
      (typeof i.replacement==='string'?(i.replacement?' 建議改為「'+i.replacement+'」':' 建議刪除。'):'')));
  }
  return lines.join('\n\n');
}
window.onbeforeprint=report;
bind('print',()=>{if ($('grade').reportValidity() && report()) window.print();});
bind('copyButton',async()=>{
  if (!$('grade').reportValidity()) return;
  const text=report();
  if (!text) return;
  const owner=assignment;
  try {
    await navigator.clipboard.writeText(text);
    if (assignment===owner) set('outputStatus','已複製完整文字回饋。');
  } catch {
    if (assignment!==owner) return;
    const area=element('textarea',text);
    area.readOnly=true;
    set('outputStatus','無法自動複製，請手動複製下方文字。');
    $('outputStatus').append(area);
    area.select();
  }
});
function reset(all) {
  if (editing && !window.confirm('將捨棄尚未分析的修改，確定繼續？')) return;
  if (all) {
    $('setup').reset();
    choosePicture(null);
    $('promptMode').children[0].click();
    $('sourceMode').children[0].click();
    $('target').oninput();
  }
  choosePdf(null);
  releaseScans();
  historyStack.length=0;
  original=draft=assignment=null;
  editing=false;
  for (const id of ['pastedEssay','student','className','seat','comment','grade','draftText','filter']) $(id).value='';
  $('relevance').selectedIndex=0;
  set('strength','');
  for (const id of ['report','annotatedEssay','issueList','studentInfo','outputStatus','summary','scoreRange','scoreReason','stats','feedback','advice','proofNote','confidence','meta','prompt','description']) set(id,'');
  $('pastedEssay').oninput();
  screen('setup');
  if (!all) $(pdfMode?'pdfFile':'pastedEssay').focus();
}
bind('nextStudent',()=>reset(false));
bind('newButton',()=>reset(true));
