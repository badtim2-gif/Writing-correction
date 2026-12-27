/* global Review, pdfjsLib, Tesseract, HeicTo */
const Scans = (() => {
  const scripts = new Map();
  const imageExtensions = 'jpg jpe jpeg jfif png webp avif bmp gif heic heif'.split(' ').map(ext=>'.'+ext);
  const imageTypes = ['image/jpeg','image/png','image/webp','image/avif','image/bmp','image/x-ms-bmp','image/gif',
    'image/heic','image/heif','image/heic-sequence','image/heif-sequence'];
  const accept = ['application/pdf','.pdf',...imageExtensions,...imageTypes].join(',');
  function fileKind(file) {
    if (!file) return null;
    const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
    if (ext === '.pdf' || file.type === 'application/pdf') return 'pdf';
    return imageExtensions.includes(ext) || imageTypes.includes(file.type) ? 'image' : null;
  }

  function load(url) {
    if (!scripts.has(url)) scripts.set(url, new Promise((resolve,reject) => {
      const script = document.createElement('script');
      script.src = url;
      script.onload = resolve;
      script.onerror = () => {
        script.remove();
        scripts.delete(url);
        reject(Error('辨識工具載入失敗，請檢查網路或改貼原文。'));
      };
      document.head.append(script);
    }));
    return scripts.get(url);
  }
  async function renderPdf(doc, number, angle) {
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

  async function imageCanvas(blob) {
    const url = URL.createObjectURL(blob);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      // Print-sized photos can be very large. Keep one bounded raster per page.
      const scale = Math.min(1,2600/Math.max(image.naturalWidth,image.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1,Math.round(image.naturalWidth*scale));
      canvas.height = Math.max(1,Math.round(image.naturalHeight*scale));
      const context = canvas.getContext('2d',{alpha:false});
      context.fillStyle = 'white';
      context.fillRect(0,0,canvas.width,canvas.height);
      // drawImage uses the default/first frame for animated images.
      context.drawImage(image,0,0,canvas.width,canvas.height);
      return canvas;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function rotateImage(source,angle) {
    if (!angle) return source;
    const canvas = document.createElement('canvas');
    const sideways = angle === 90 || angle === 270;
    canvas.width = sideways ? source.height : source.width;
    canvas.height = sideways ? source.width : source.height;
    const context = canvas.getContext('2d',{alpha:false});
    context.translate(canvas.width/2,canvas.height/2);
    context.rotate(angle*Math.PI/180);
    context.drawImage(source,-source.width/2,-source.height/2);
    return canvas;
  }

  async function readImage(file,job) {
    try {
      return await imageCanvas(file);
    } catch {
      job.signal.throwIfAborted();
      if (!/\.hei[cf]$/i.test(file.name) && !/^image\/hei[cf](?:-sequence)?$/.test(file.type)) {
        throw Error('無法開啟「'+file.name+'」。請確認圖片可正常開啟，或另存為 JPG／PNG 後重試。');
      }
    }
    job.status('正在本機轉檔 · '+file.name);
    try {
      await load('https://cdn.jsdelivr.net/npm/heic-to@1.6.7/dist/iife/heic-to.js');
    } catch {
      throw Error('無法載入「'+file.name+'」所需的 HEIC 轉檔元件。請檢查網路後重試。');
    }
    job.signal.throwIfAborted();
    try {
      const png = await HeicTo({blob:file,type:'image/png'});
      job.signal.throwIfAborted();
      return await imageCanvas(png);
    } catch {
      job.signal.throwIfAborted();
      throw Error('無法轉換「'+file.name+'」。請確認照片可正常開啟，或另存為 JPG／PNG 後重試。');
    }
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
  async function recognize(render, number, job, manualAngle) {
    const worker = await getWorker(job);
    job.signal.throwIfAborted();
    const source = await render(number,manualAngle || 0);
    job.signal.throwIfAborted();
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
      const canvas = !manual && angle ? await render(number,angle) : source;
      job.signal.throwIfAborted();
      const {data} = await worker.recognize(canvas);
      job.signal.throwIfAborted();
      const text = data.text.trim();
      const confidence = data.confidence || 0;
      const quality = confidence + Math.min(40,Review.words(text).length) - (Review.noisy(text)?70:0);
      if (!best || quality > best.quality) best = {number,text,angle,confidence,quality};
      if (confidence>=70 && !Review.noisy(text)) break;
    }
    return best;
  }
  async function readPdf(file,job) {
    const cdn = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
    await load(cdn+'pdf.min.js');
    pdfjsLib.GlobalWorkerOptions.workerSrc=cdn+'pdf.worker.min.js';
    const data=await file.arrayBuffer();
    job.signal.throwIfAborted();
    job.loading = pdfjsLib.getDocument({data,isEvalSupported:false});
    const doc = await job.loading.promise;
    const render = (number,angle) => renderPdf(doc,number,angle);
    const pages=[];
    for (let number=1;number<=doc.numPages;number++) {
      job.signal.throwIfAborted();
      job.status('擷取文字 · 第 '+number+' / '+doc.numPages+' 頁');
      const page = await doc.getPage(number);
      const text = extract((await page.getTextContent()).items);
      const readable = Review.words(text).length >= 3 && !Review.noisy(text);
      pages.push(readable ? {number,text,angle:0,confidence:null} : await recognize(render,number,job));
      page.cleanup();
    }
    return {label:'PDF ',pages,render,dispose:()=>doc.destroy().catch(()=>{})};
  }

  async function readImages(files,job) {
    const pages = [];
    const rasters = [];
    for (const [index,file] of files.entries()) {
      const number = index+1;
      job.signal.throwIfAborted();
      job.status('讀取第 '+number+' / '+files.length+' 頁 · '+file.name);
      const canvas = await readImage(file,job);
      job.signal.throwIfAborted();
      const result = await recognize((_,angle)=>rotateImage(canvas,angle),number,job);
      const raster = await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      job.signal.throwIfAborted();
      if (!raster) throw Error('無法保留「'+file.name+'」的預覽，請縮小圖片後再試。');
      rasters.push(raster);
      pages.push({...result,name:file.name});
    }
    async function render(number,angle) {
      return rotateImage(await imageCanvas(rasters[number-1]),angle);
    }
    return {label:'圖片 ',pages,render,dispose:()=>{rasters.length=0;}};
  }

  function read(files,job) {
    return fileKind(files[0]) === 'pdf' ? readPdf(files[0],job) : readImages(files,job);
  }
  return {accept,fileKind,read,recognize};
})();
