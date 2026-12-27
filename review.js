// Pure text rules shared by the browser and the regression tests.
const Review = (() => {
  const categories = { spelling:'拼字與大小寫', grammar:'文法與用字', punctuation:'標點', style:'表達建議' };
  const words = text => text.match(/[a-z]+(?:['’\-][a-z]+)*/gi) || [];
  function noisy(text) {
    const tokens = words(text);
    const letters = (text.match(/[a-z]/gi) || []).length;
    const singles = tokens.filter(w => /^[b-hj-z]$/i.test(w)).length;
    return !letters || letters < text.replace(/\s/g,'').length * .62 ||
      (tokens.length >= 6 && singles / tokens.length > .32);
  }

  function local(text) {
    const list = [];
    function add(offset, original, category, message, replacement) {
      list.push({ offset, original, category, message, replacement });
    }
    for (const m of text.matchAll(/\bi\b/g)) add(m.index, m[0], 'spelling', '第一人稱代名詞 I 要大寫。', 'I');
    for (const m of text.matchAll(/\b(an?) +([a-z]+)\b/gi)) {
      const word = m[2];
      if (/^[A-Z]/.test(word) || /^(eu|one|once|herb|historic|hotel|ouija)/i.test(word)) continue;
      if (/^u/i.test(word) && !/^(umb|unc|und|une|unf|unk|unp|unt|up|urg|ug|ult)/i.test(word)) continue;
      const vowel = /^(?:[aeiou]|hour|honest|honor|honour|heir)/i.test(word);
      const article = vowel ? 'an' : 'a';
      if (m[1].toLowerCase() !== article) {
        const fixed = /^[A-Z]/.test(m[1]) ? 'A' + article.slice(1) : article;
        add(m.index, m[0], 'grammar', '冠詞依下一個字的起始發音選用，母音音素前通常用 an。', fixed + ' ' + word);
      }
    }
    const contractions = {dont:"don't",wont:"won't",isnt:"isn't",arent:"aren't",didnt:"didn't",doesnt:"doesn't",im:"I'm",teh:'the',recieve:'receive',becuase:'because',alot:'a lot'};
    for (const m of text.matchAll(/\b(dont|wont|isnt|arent|didnt|doesnt|im|teh|recieve|becuase|alot)\b/gi)) {
      const fix = contractions[m[0].toLowerCase()];
      add(m.index,m[0],'spelling',fix.includes("'") ? '這個縮寫需要撇號。' : '請檢查單字拼法或分詞。', /^[A-Z]/.test(m[0]) ? fix[0].toUpperCase()+fix.slice(1) : fix);
    }
    for (const m of text.matchAll(/\b(he|she|it|we|they|you|I) +(are|is|am|has|have|do|does)\b/gi)) {
      const singular = /^(he|she|it)$/i.test(m[1]);
      const verb = m[2].toLowerCase();
      const correct = /^(am|is|are)$/.test(verb) ? (singular ? 'is' : /^i$/i.test(m[1]) ? 'am' : 'are')
        : /^ha/.test(verb) ? (singular ? 'has':'have') : (singular ? 'does':'do');
      if (verb !== correct) add(m.index+m[0].length-verb.length,m[2],'grammar','請確認動詞與主詞的人稱及單複數一致。',correct);
    }
    for (const m of text.matchAll(/[ \t]+([,.!?;:])/g)) add(m.index,m[0],'punctuation','標點符號前不需要空格。',m[1]);
    for (const m of text.matchAll(/[a-z]([,;!?])(?=[A-Za-z])/g)) add(m.index+1,m[1],'punctuation','標點符號後應留空格。',m[1]+' ');
    for (const m of text.matchAll(/(?:^|[.!?]\s+)([a-z])/g)) {
      const offset = m.index + m[0].length - 1;
      if (!/\b(?:e\.g|i\.e|etc|vs|mr|mrs|dr|prof|[a-z])\.\s+$/i.test(text.slice(Math.max(0,offset-14),offset)))
        add(offset,m[1],'spelling','請確認句首是否應大寫。',m[1].toUpperCase());
    }
    for (const m of text.matchAll(/\bvery\s+(good|bad|big|small|beautiful|interesting)\b/gi))
      add(m.index,m[0],'style','可以用更具體的形容詞，或用例子說明你的感受。');
    return list;
  }

  function cloud(text, matches) {
    if (!Array.isArray(matches)) throw new Error('校對資料格式異常');
    return matches.map(m => {
      const type = [m.rule?.category?.id, m.rule?.issueType].join(' ').toUpperCase();
      const category = /STYLE|REDUNDANCY|REGISTER|NONSTANDARD|CREATIVE/.test(type) ? 'style'
        : /PUNCTUATION|TYPOGRAPHY|WHITESPACE/.test(type) ? 'punctuation'
        : /TYPOS|CASING|MISSPELLING/.test(type) ? 'spelling' : 'grammar';
      return {offset:m.offset, original:text.slice(m.offset,m.offset+m.length),category,
        replacement:m.replacements?.[0]?.value, message:m.message || '請依上下文檢查用法。'};
    });
  }

  function analyse(text, extra = []) {
    const items = [...extra,...local(text)].sort((a,b) => a.offset-b.offset ||
      Number(a.category==='style')-Number(b.category==='style') || b.original.length-a.original.length);
    let end = -1;
    return items.filter(item => {
      if (!Number.isInteger(item.offset) || item.offset < 0 || item.offset > text.length || item.offset < end) return false;
      end = item.offset + Math.max(1,item.original.length);
      return true;
    });
  }

  function evaluate(text, issues, target, max) {
    const count = words(text).length;
    const paragraphs = text.split(/\n\s*\n/).filter(p => words(p).length).length;
    const sentences = text.split(/[.!?]+/).filter(s => words(s).length).length;
    const errors = issues.filter(i => i.category !== 'style').length;
    const min = Math.max(3,Math.ceil(target/4));
    const reason = noisy(text) ? '疑似亂碼或非英文，請核對原文。' : count < min ? '不足 ' + min + ' 個英文單字，暫不估分。' : '';
    const completion = Math.min(1,count/target);
    // A single deduction per distinct issue. Structure is only an observable proxy.
    const accuracy = Math.max(0,1 - errors * 5 / Math.max(1,count));
    const structure = .5*Math.min(1,paragraphs/2) + .5*Math.min(1,sentences/4);
    const centre = (.65*accuracy + .2*completion + .15*structure) * Math.sqrt(completion);
    const low = Math.max(0,Math.round(max*(centre-.12)));
    const high = Math.min(max,Math.round(max*(centre+.06)));
    const advice = [];
    if (reason) advice.push(reason);
    if (count < target) advice.push('距離建議篇幅還有 '+(target-count)+' 字，可補充理由或例子。');
    if (paragraphs === 1 && count >= 60) advice.push('可依重點分段，讓讀者更容易掌握思路。');
    for (const [key,label] of Object.entries(categories)) {
      const n = issues.filter(i => i.category===key).length;
      if (n && key!=='style') advice.push('請複查'+label+'（'+n+' 處）。');
    }
    if (!advice.length) advice.push('已達建議篇幅。請再確認各段是否回應題目，並用細節支持看法。');
    return {count,paragraphs,sentences,errors,reason,range:reason ? null : low+'–'+high,advice};
  }
  return { categories,words,noisy,analyse,evaluate,cloud };
})();
if (typeof module !== 'undefined') module.exports = Review;
