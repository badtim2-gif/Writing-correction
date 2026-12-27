/* global Review, pdfjsLib, Tesseract */
const Scans = (() => {
  const scripts = new Map();
  function load(url) {
    if (!scripts.has(url)) scripts.set(url, new Promise((resolve,reject) => {
      const script = document.createElement('script');
      script.src = url;
      script.onload = resolve;
      script.onerror = () => {
        scripts.delete(url);
        reject(Error('辨識工具載入失敗，請檢查網路或改貼原文。'));
      };
      document.head.append(script);
    }));
    return scripts.get(url);
  }
  async function render(doc, number, angle) {
    const page = await doc.getPage(number);
    const rotation = (page.rotate + angle) % 360;
    const full = page.getViewport({scale:1,rotation});
    const scale = Math.min(3,2600/Math.max(full.width,full.height));
    const viewport = page.getViewport({scale,rotation});
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
    return canvas;
  }
  function extract(items) {
    let result = '', previous;
    for (const item of items) {
      if (!item.str) continue;
      if (previous) {
        const gap = Math.abs(item.transform[5]-previous.transform[5]);
        if (gap > previous.height*1.65) result += '\n\n';
        else if (previous.hasEOL || gap > previous.height*.6) result += '\n';
        else if (item.transform[4]-previous.transform[4]-previous.width > previous.height*.15) result += ' ';
      }
      result += item.str;
      previous = item;
    }
    return result.trim();
  }

  async function getWorker(job) {
    if (!job.worker) {
      await load('https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js');
      job.signal.throwIfAborted();
      job.worker = await Tesseract.createWorker('eng',1,{
        legacyCore:true,legacyLang:true,
        logger:m => {
          if (m.status==='recognizing text') job.status(job.label+' · '+Math.round(m.progress*100)+'%');
        },
        errorHandler:() => job.fail('文字辨識失敗，請改貼原文或重試。')
      });
      if (job.signal.aborted) {
        job.worker.terminate();
        job.signal.throwIfAborted();
      }
    }
    return job.worker;
  }
  async function recognize(doc, number, job, manualAngle) {
    const worker = await getWorker(job);
    const source = await render(doc,number,manualAngle || 0);
    const manual = manualAngle !== undefined;
    let first = 0;
    if (!manual) {
      try {
        const detection = await worker.detect(source);
        first = (360 - Number(detection.data.orientation_degrees || 0)) % 360;
      } catch { /* Sparse pages may have no orientation. */ }
    }
    let best;
    for (const angle of manual ? [manualAngle] : new Set([first,0,90,180,270])) {
      job.signal.throwIfAborted();
      job.label = '第 '+number+' 頁 · 辨識 '+angle+'°';
      job.status(job.label);
      const canvas = !manual && angle ? await render(doc,number,angle) : source;
      const {data} = await worker.recognize(canvas);
      const text = data.text.trim();
      const confidence = data.confidence || 0;
      const quality = confidence + Math.min(40,Review.words(text).length) - (Review.noisy(text)?70:0);
      if (!best || quality > best.quality) best = {number,text,angle,confidence,quality};
      if (confidence>=70 && !Review.noisy(text)) break;
    }
    return best;
  }
  async function read(file,job) {
    const cdn = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
    await load(cdn+'pdf.min.js');
    pdfjsLib.GlobalWorkerOptions.workerSrc=cdn+'pdf.worker.min.js';
    const data=await file.arrayBuffer();
    job.signal.throwIfAborted();
    job.loading = pdfjsLib.getDocument({data,isEvalSupported:false});
    const doc = await job.loading.promise;
    const pages=[];
    for (let number=1;number<=doc.numPages;number++) {
      job.signal.throwIfAborted();
      job.status('擷取文字 · 第 '+number+' / '+doc.numPages+' 頁');
      const page = await doc.getPage(number);
      const text = extract((await page.getTextContent()).items);
      const readable = Review.words(text).length >= 3 && !Review.noisy(text);
      pages.push(readable ? {number,text,angle:0,confidence:null} : await recognize(doc,number,job));
      page.cleanup();
    }
    return {doc,pages};
  }
  return {read,render,recognize};
})();
