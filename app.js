/* global pdfjsLib, Tesseract */
const state = { file: null, topicImageFile: null, topicImageUrl: '', text: '', issues: [], ocrConfidence: null, ocrRotations: [], inputSource: '', topic: '', topicImageDescription: '', maxScore: 20, level: 'senior' };
const $ = (selector) => document.querySelector(selector);
const escapeHtml = (value) => value.replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));

function getPromptDescription() {
  const prompt = state.topic || `看圖寫作題目：${state.topicImageFile?.name || '已上傳圖片'}`;
  return state.topicImageDescription ? `${prompt}（圖片說明：${state.topicImageDescription}）` : prompt;
}

if (window.pdfjsLib) pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

function setProgress(percent, kicker, title, detail) {
  $('#processKicker').textContent = kicker;
  $('#processTitle').textContent = title;
  $('#processDetail').textContent = detail;
  $('#progressBar').style.width = `${Math.max(0, Math.min(100, percent))}%`;
  $('#progressText').textContent = `${Math.round(percent)}%`;
}

function setFile(file) {
  state.file = file || null;
  $('#fileName').textContent = file ? `${file.name} · ${(file.size / 1024 / 1024).toFixed(2)} MB` : '尚未選擇檔案';
  $('#formError').textContent = '';
}

function setTopicImage(file) {
  if (state.topicImageUrl) URL.revokeObjectURL(state.topicImageUrl);
  state.topicImageFile = null; state.topicImageUrl = '';
  $('#topicImageName').textContent = '尚未選擇圖片';
  $('#topicImagePreview').classList.add('hidden'); $('#topicImagePreviewImg').removeAttribute('src');
  if (!file) return;
  if (!file.type.startsWith('image/')) { $('#formError').textContent = '題目圖片請上傳 JPG、PNG 或 WebP 格式。'; return; }
  state.topicImageFile = file; state.topicImageUrl = URL.createObjectURL(file);
  $('#topicImageName').textContent = file.name; $('#topicImagePreviewImg').src = state.topicImageUrl;
  $('#topicImagePreview').classList.remove('hidden'); $('#formError').textContent = '';
}

function rotateCanvasClockwise(source, degrees) {
  const angle = ((Math.round(degrees) % 360) + 360) % 360;
  if (!angle) return source;
  const canvas = document.createElement('canvas');
  canvas.width = angle === 90 || angle === 270 ? source.height : source.width;
  canvas.height = angle === 90 || angle === 270 ? source.width : source.height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((angle * Math.PI) / 180);
  context.drawImage(source, -source.width / 2, -source.height / 2);
  return canvas;
}

function ocrQuality(result) {
  const text = result.data.text || '';
  const words = text.match(/\b[A-Za-z]{2,}\b/g) || [];
  const letters = (text.match(/[A-Za-z]/g) || []).length;
  const meaningfulRatio = letters / Math.max(text.replace(/\s/g, '').length, 1);
  return (result.data.confidence || 0) + Math.min(words.length * 2, 55) + meaningfulRatio * 35;
}

async function recognizeBestOrientation(worker, source, detectedDegrees) {
  const firstRotation = [90, 180, 270].includes(detectedDegrees) ? detectedDegrees : 0;
  let bestRotation = firstRotation;
  let bestResult = await worker.recognize(rotateCanvasClockwise(source, firstRotation));
  let bestQuality = ocrQuality(bestResult);
  if ((bestResult.data.confidence || 0) >= 70) return { result: bestResult, rotation: bestRotation };

  for (const rotation of [0, 90, 180, 270]) {
    if (rotation === firstRotation) continue;
    const result = await worker.recognize(rotateCanvasClockwise(source, rotation));
    const quality = ocrQuality(result);
    if (quality > bestQuality) { bestResult = result; bestRotation = rotation; bestQuality = quality; }
  }
  return { result: bestResult, rotation: bestRotation };
}

$('#pdfFile').addEventListener('change', (event) => setFile(event.target.files[0]));
$('#topicImage').addEventListener('change', (event) => setTopicImage(event.target.files[0]));
['dragenter', 'dragover'].forEach((eventName) => $('#dropZone').addEventListener(eventName, (event) => { event.preventDefault(); $('#dropZone').classList.add('dragging'); }));
['dragleave', 'drop'].forEach((eventName) => $('#dropZone').addEventListener(eventName, (event) => { event.preventDefault(); $('#dropZone').classList.remove('dragging'); }));
$('#dropZone').addEventListener('drop', (event) => {
  const file = [...event.dataTransfer.files].find((item) => item.type === 'application/pdf' || item.name.toLowerCase().endsWith('.pdf'));
  if (file) { $('#pdfFile').files = event.dataTransfer.files; setFile(file); }
  else $('#formError').textContent = '請上傳 PDF 格式的作文掃描檔。';
});

async function recognisePdf(file) {
  if (!window.pdfjsLib || !window.Tesseract) throw new Error('OCR 工具尚未載入。請確認網路連線後重新整理頁面。');
  setProgress(4, '正在讀取掃描檔', '準備辨識作文', 'PDF 將只在目前瀏覽器轉換為圖片。');
  const pdfDocument = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
  let fullText = '';
  let confidenceTotal = 0;
  state.ocrRotations = [];
  let activePage = 1;
  setProgress(7, '正在準備 OCR', '自動校正掃描方向', '偵測每頁文字方向後，再進行英文辨識。');
  const worker = await Tesseract.createWorker('eng', 1, { legacyCore: true, legacyLang: true, logger: (message) => {
    if (message.status === 'recognizing text' && message.progress) {
      const start = 8 + ((activePage - 1) / pdfDocument.numPages) * 65;
      setProgress(start + message.progress * (65 / pdfDocument.numPages), `正在辨識第 ${activePage} / ${pdfDocument.numPages} 頁`, '自動校正掃描方向並擷取文字', `辨識進度 ${Math.round(message.progress * 100)}%`);
    }
  }});
  try {
    for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber += 1) {
      activePage = pageNumber;
      const start = 8 + ((pageNumber - 1) / pdfDocument.numPages) * 65;
      setProgress(start, `正在辨識第 ${pageNumber} / ${pdfDocument.numPages} 頁`, '自動校正掃描方向並擷取文字', '正在偵測 90°、180°、270° 的掃描方向。');
      const page = await pdfDocument.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 2.15 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d', { willReadFrequently: true }), viewport }).promise;
      let rotationDegrees = 0;
      try {
        const detection = await worker.detect(canvas);
        const detectedDegrees = Math.round(Number(detection.data.orientation_degrees) || 0);
        if ([90, 180, 270].includes(detectedDegrees)) rotationDegrees = detectedDegrees;
      } catch { /* 文字太少而無法判斷方向時，維持原始頁面辨識。 */ }
      const directionDetail = rotationDegrees ? `已偵測到需順時針校正 ${rotationDegrees}°，正在辨識文字。` : '正在檢查正向文字辨識品質。';
      setProgress(start, `正在辨識第 ${pageNumber} / ${pdfDocument.numPages} 頁`, '自動校正掃描方向並擷取文字', directionDetail);
      const recognized = await recognizeBestOrientation(worker, canvas, rotationDegrees);
      state.ocrRotations.push(recognized.rotation);
      const result = recognized.result;
      fullText += `${pageNumber > 1 ? '\n\n' : ''}${result.data.text.trim()}`;
      confidenceTotal += result.data.confidence || 0;
    }
  } finally { await worker.terminate(); }
  state.ocrConfidence = Math.round(confidenceTotal / pdfDocument.numPages);
  return fullText.replace(/\n{3,}/g, '\n\n').trim();
}

function localIssues(text) {
  const issues = [];
  const patterns = [
    { re: /\bi\b/g, category: 'grammar', message: '英文第一人稱代名詞 I 必須大寫。', suggestion: '改為：I' },
    { re: /\b(a|an)\s+([aeiouAEIOU])/g, category: 'grammar', message: '冠詞 a / an 的選用可能不符合後方單字的發音。', suggestion: '請檢查應使用 a 或 an。' },
    { re: /\b(dont|cant|wont|isnt|arent|didnt|doesnt|im)\b/gi, category: 'spelling', message: '縮寫通常需要撇號。', suggestion: '例如：don’t、can’t、won’t、isn’t。' },
    { re: /\s+([,.!?;:])/g, category: 'punctuation', message: '標點符號前不需要空格。', suggestion: '刪除標點符號前的空格。' },
    { re: /([.!?])\s*([a-z])/g, category: 'punctuation', message: '完整句結束後，新句通常應以大寫字母開頭。', suggestion: '檢查句首大寫與標點。' },
    { re: /\bvery\s+(good|bad|big|small|beautiful|interesting)\b/gi, category: 'style', message: '可使用更精確的形容詞，讓表達更具體。', suggestion: '例如以 excellent、harmful、enormous、fascinating 等字替換。' }
  ];
  patterns.forEach((pattern) => {
    for (const match of text.matchAll(pattern.re)) issues.push({ offset: match.index, length: match[0].length, original: match[0], category: pattern.category, message: pattern.message, suggestion: pattern.suggestion });
  });
  return issues;
}

async function languageToolIssues(text) {
  const body = new URLSearchParams({ text, language: 'en-US', enabledOnly: 'false' });
  const response = await fetch('https://api.languagetool.org/v2/check', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  if (!response.ok) throw new Error('雲端英文校對服務暫時無法使用。');
  const data = await response.json();
  return data.matches.slice(0, 80).map((match) => {
    const categoryName = match.rule?.category?.id || '';
    const issueType = /PUNCTUATION|TYPOGRAPHY/.test(categoryName) ? 'punctuation' : /TYPOS|CASING|MISSPELLING/.test(categoryName) ? 'spelling' : 'grammar';
    const replacement = match.replacements?.[0]?.value;
    return { offset: match.offset, length: match.length, original: text.slice(match.offset, match.offset + match.length), category: issueType, message: match.message || '此處的英文用法可能需要調整。', suggestion: replacement ? `建議改為：${replacement}` : '請依上下文確認此處的表達方式。' };
  });
}

function deDuplicateIssues(items) {
  const seen = new Set();
  return items.sort((a, b) => a.offset - b.offset || b.length - a.length).filter((item) => {
    const key = `${item.offset}:${item.length}:${item.message}`;
    if (seen.has(key)) return false; seen.add(key); return true;
  }).filter((item, index, all) => !all.some((other, otherIndex) => otherIndex < index && item.offset < other.offset + other.length && other.offset <= item.offset));
}

function categoryLabel(category) { return ({ spelling: '拼字／大小寫', grammar: '文法／用字', punctuation: '標點符號', style: '表達建議' }[category] || '用法建議'); }

function renderAnnotated(text, issues) {
  let cursor = 0; let html = '';
  issues.forEach((issue) => {
    if (issue.offset < cursor) return;
    html += escapeHtml(text.slice(cursor, issue.offset));
    const segment = text.slice(issue.offset, issue.offset + issue.length);
    html += `<mark class="error-mark error-${issue.category}" title="${escapeHtml(issue.message)}">${escapeHtml(segment)}</mark>`;
    cursor = issue.offset + issue.length;
  });
  html += escapeHtml(text.slice(cursor));
  $('#annotatedEssay').innerHTML = html || '未辨識到英文文字。你可以直接在此貼上或輸入作文內容。';
}

function renderIssues(issues) {
  const list = $('#issueList'); list.innerHTML = '';
  $('#issueBadge').textContent = `${issues.length} 項`;
  if (!issues.length) { list.innerHTML = '<p class="no-issues">尚未發現明確的語言問題。仍建議老師依題意與內容深度進行確認。</p>'; return; }
  const template = $('#issueTemplate');
  issues.forEach((issue) => {
    const node = template.content.cloneNode(true);
    node.querySelector('.issue-type').classList.add(issue.category);
    node.querySelector('.issue-type').textContent = categoryLabel(issue.category).slice(0, 1);
    node.querySelector('.issue-original').textContent = `「${issue.original || '此處'}」 · ${categoryLabel(issue.category)}`;
    node.querySelector('.issue-message').textContent = issue.message;
    node.querySelector('.issue-suggestion').textContent = issue.suggestion;
    list.appendChild(node);
  });
}

function calculateEvaluation(text, issues) {
  const words = (text.match(/[A-Za-z]+(?:['’][A-Za-z]+)?/g) || []).length;
  const sentenceCount = Math.max(1, (text.match(/[.!?]+/g) || []).length);
  const paragraphs = Math.max(1, text.split(/\n\s*\n/).filter(Boolean).length);
  const density = issues.length / Math.max(words, 1);
  const levelTarget = { junior: 80, senior: 120, college: 170 }[state.level];
  const language = Math.max(28, Math.min(94, Math.round(93 - density * 230)));
  const mechanics = Math.max(30, Math.min(95, Math.round(95 - issues.filter((issue) => issue.category === 'punctuation' || issue.category === 'spelling').length / Math.max(sentenceCount, 1) * 17)));
  const organization = Math.max(42, Math.min(88, Math.round(58 + Math.min(paragraphs, 3) * 9 + (sentenceCount >= 4 ? 8 : 0))));
  const content = Math.max(45, Math.min(86, Math.round(59 + Math.min(words / levelTarget, 1.25) * 20 + (words > 45 ? 4 : 0))));
  const average = (language + mechanics + organization + content) / 4;
  const centre = Math.max(1, Math.round(state.maxScore * average / 100));
  const spread = Math.max(1, Math.round(state.maxScore * (issues.length > 8 ? .11 : .08)));
  const low = Math.max(1, centre - spread); const high = Math.min(state.maxScore, centre + spread);
  const title = average >= 82 ? '表現穩健，具備良好基礎' : average >= 66 ? '主旨可辨，仍有可提升空間' : '建議從句子正確性開始加強';
  const grammarCount = issues.filter((issue) => issue.category === 'grammar').length;
  const strength = [];
  if (words >= levelTarget) strength.push('作文長度符合此程度的基本期待。'); else strength.push('已能以英文完成完整的寫作嘗試。');
  if (sentenceCount >= 5) strength.push('有使用多個句子傳達想法。'); else strength.push('內容可作為進一步擴寫的基礎。');
  const next = [];
  if (grammarCount) next.push('優先逐句檢查主詞、動詞與時態是否一致。');
  if (issues.some((issue) => issue.category === 'spelling')) next.push('完成後朗讀一次，特別核對拼字與大小寫。');
  if (words < levelTarget) next.push(`可再補充例子或理由，目標至少 ${levelTarget} 字左右。`); else next.push('補充更具體的例子，讓論點更有說服力。');
  const comment = `這篇作文共有 ${words} 個英文單字、約 ${sentenceCount} 個句子。${issues.length ? `系統標記了 ${issues.length} 個可優先修正的項目；修正後能明顯提升語言正確性。` : '目前未發現明確的表層語言錯誤，下一步可著重於論點的深度與例子的具體性。'} ${state.topic || state.topicImageFile ? '評分時也請確認內容是否有回應題目要求。' : ''}`;
  return { words, sentenceCount, paragraphs, language, mechanics, organization, content, low, high, title, strength, next, comment, lengthNote: words >= levelTarget ? '長度達到建議基準' : `建議可發展至約 ${levelTarget} 字`, issueNote: issues.length ? `每百字約 ${Math.round(issues.length / Math.max(words, 1) * 100)} 項` : '表層錯誤不明顯' };
}

function renderEvaluation(evaluation) {
  const promptDescription = getPromptDescription();
  const correctedPages = state.ocrRotations.map((degrees, index) => degrees ? `第 ${index + 1} 頁 ${degrees}°` : '').filter(Boolean);
  const rotationDescription = correctedPages.length ? ` · 已校正：${correctedPages.join('、')}` : '';
  $('#resultMeta').textContent = `${promptDescription} · ${({ junior: '國中', senior: '高中', college: '大專' }[state.level])} · 滿分 ${state.maxScore} 分${rotationDescription}`;
  $('#scoreRange').textContent = `${evaluation.low}–${evaluation.high}`; $('#scoreOutOf').textContent = `/ ${state.maxScore}`;
  $('#scoreRationale').textContent = '依文字長度、組織、語言及錯誤密度估算'; $('#wordCount').textContent = evaluation.words; $('#lengthNote').textContent = evaluation.lengthNote; $('#issueCount').textContent = state.issues.length; $('#issueNote').textContent = evaluation.issueNote;
  if (state.inputSource === 'pasted') { $('#ocrConfidence').textContent = '直接貼上'; $('#ocrConfidenceUnit').textContent = ''; $('#ocrConfidenceNote').textContent = '略過本機 OCR，直接校對文字'; }
  else { $('#ocrConfidence').textContent = state.ocrConfidence ?? '—'; $('#ocrConfidenceUnit').textContent = '%'; $('#ocrConfidenceNote').textContent = '掃描清晰度會影響結果'; }
  $('#overallTitle').textContent = evaluation.title; $('#overallComment').textContent = evaluation.comment;
  $('#strengthList').innerHTML = evaluation.strength.map((item) => `<li>${escapeHtml(item)}</li>`).join(''); $('#nextList').innerHTML = evaluation.next.map((item) => `<li>${escapeHtml(item)}</li>`).join('');
  const rubric = [{ name: '內容與切題性', value: evaluation.content }, { name: '組織與連貫性', value: evaluation.organization }, { name: '語言與用字', value: evaluation.language }, { name: '拼字與標點', value: evaluation.mechanics }];
  $('#rubricList').innerHTML = rubric.map((item) => `<div class="rubric-item"><div><span>${item.name}</span><b>${item.value} / 100</b></div><div class="rubric-track"><span style="width:${item.value}%"></span></div></div>`).join('');
}

async function analyseText(text, useCloud) {
  const cleanText = text.trim(); if (!cleanText) throw new Error('沒有辨識到英文文字。請確認掃描品質，或直接在辨識文字區輸入作文。');
  setProgress(78, '正在校對英文', '找出拼字、文法與標點問題', useCloud ? '正使用雲端英文校對服務補強分析。' : '正使用本機規則進行初步分析。');
  const local = localIssues(cleanText);
  let cloud = [];
  if (useCloud) { try { cloud = await languageToolIssues(cleanText); } catch (error) { $('#formError').textContent = '雲端校對暫時無法使用，已改採本機初步分析。'; } }
  state.text = cleanText; state.issues = deDuplicateIssues([...cloud, ...local]);
  renderAnnotated(cleanText, state.issues); renderIssues(state.issues); renderEvaluation(calculateEvaluation(cleanText, state.issues));
}

function showResults() { $('#processing').classList.add('hidden'); $('#results').classList.remove('hidden'); $('#stepTwo').classList.add('active'); $('#stepThree').classList.add('active'); $('#results').scrollIntoView({ behavior: 'smooth', block: 'start' }); }

$('#essayForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  state.topic = $('#topic').value.trim(); state.topicImageDescription = $('#topicImageDescription').value.trim(); state.maxScore = Number($('#maxScore').value) || 20; state.level = $('#level').value;
  if (!state.topic && !state.topicImageFile) { $('#formError').textContent = '請輸入文字作文題目，或上傳一張看圖寫作題目圖片。'; return; }
  const pastedText = $('#pastedEssay').value.trim();
  if (!state.file && !pastedText) { $('#formError').textContent = '請上傳學生作文掃描 PDF，或直接貼上已辨識的英文作文文字。'; return; }
  if (state.file && state.file.type && state.file.type !== 'application/pdf' && !state.file.name.toLowerCase().endsWith('.pdf')) { $('#formError').textContent = '請上傳 PDF 格式的檔案。'; return; }
  $('#formError').textContent = ''; $('#processing').classList.remove('hidden'); $('#results').classList.add('hidden'); $('#startButton').disabled = true;
  try {
    const usePastedText = Boolean(pastedText);
    state.inputSource = usePastedText ? 'pasted' : 'pdf';
    if (usePastedText) { state.ocrConfidence = null; state.ocrRotations = []; setProgress(66, '已取得貼上文字', '略過本機 OCR', '正在進行英文校對與評分。'); }
    const text = usePastedText ? pastedText : await recognisePdf(state.file);
    await analyseText(text, $('#cloudCheck').checked); setProgress(100, '批改完成', '已完成作文回饋', '你可以修正辨識文字後再次分析。'); showResults();
  }
  catch (error) { $('#processing').classList.add('hidden'); $('#formError').textContent = error.message || '處理檔案時發生問題，請換一份清晰的 PDF 後再試。'; }
  finally { $('#startButton').disabled = false; }
});

$('#reanalyzeButton').addEventListener('click', async () => {
  const text = $('#annotatedEssay').innerText;
  $('#processing').classList.remove('hidden'); $('#reanalyzeButton').disabled = true;
  try { await analyseText(text, $('#cloudCheck').checked); showResults(); } catch (error) { alert(error.message); $('#processing').classList.add('hidden'); } finally { $('#reanalyzeButton').disabled = false; }
});

$('#newButton').addEventListener('click', () => { $('#results').classList.add('hidden'); $('#stepTwo').classList.remove('active'); $('#stepThree').classList.remove('active'); $('#essayForm').reset(); $('#maxScore').value = 20; setFile(null); setTopicImage(null); state.topic = ''; state.topicImageDescription = ''; state.text = ''; state.issues = []; state.ocrRotations = []; state.inputSource = ''; window.scrollTo({ top: 0, behavior: 'smooth' }); });
$('#copyButton').addEventListener('click', async () => {
  const evaluation = calculateEvaluation(state.text, state.issues);
  const issueText = state.issues.map((item, index) => `${index + 1}. ${item.original}：${item.message} ${item.suggestion}`).join('\n');
  const promptDescription = getPromptDescription();
  const report = `英文作文批改回饋\n題目：${promptDescription}\n建議分數：${evaluation.low}–${evaluation.high} / ${state.maxScore}\n\n整體評語：${evaluation.comment}\n\n錯誤與建議：\n${issueText || '未發現明確的表層語言錯誤。'}`;
  try { await navigator.clipboard.writeText(report); $('#copyButton').textContent = '已複製'; setTimeout(() => { $('#copyButton').textContent = '複製回饋'; }, 1600); } catch { alert('無法自動複製，請手動選取內容。'); }
});
