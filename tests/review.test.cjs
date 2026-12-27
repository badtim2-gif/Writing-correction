const test = require('node:test');
const assert = require('node:assert/strict');
const review = require('../review.js');
function grade(text, target=120, max=20) {
  return review.evaluate(text, review.analyse(text), target, max);
}
test('常見的冠詞與發音例外不誤判',()=>{
  const correct='I ate an apple. I have an umbrella. She is a university student. We waited an hour.';
  assert.deepEqual(review.analyse(correct),[]);
  assert.deepEqual(review.analyse('I ate a banana and a apple with an friend.').map(i=>i.replacement),['an apple','a friend']);
});
test('短文、疑似亂碼暫停估分，25% 邊界可以估分',()=>{
  assert.equal(grade('Hello.').range,null);
  assert.equal(grade('= E B 1 | ? % 5 3 a B 3 '.repeat(12)).range,null);
  const ten='I went to the shop with my friends after school. ';
  assert.equal(grade(ten.repeat(3),121).range,null);
  const short=grade(ten.repeat(3)), long=grade(ten.repeat(12));
  assert.ok(short.range && long.range);
  assert.ok(parseInt(short.range)<parseInt(long.range));
  assert.ok(Number(long.range.split('–')[1])<=20);
});
test('表達建議與重疊校對不重複扣分',()=>{
  const text='My work is very good. '.repeat(10);
  const issues=review.analyse(text);
  assert.equal(issues.length,10);
  assert.equal(grade(text).range,review.evaluate(text,[],120,20).range);
  const extra=review.cloud('She are busy.',[{offset:4,length:3,rule:{category:{id:'GRAMMAR'}},replacements:[{value:'is'}]}]);
  assert.equal(review.analyse('She are busy.',extra).length,1);
});
test('核對拼字、標點及動詞的替換位置',()=>{
  const text='I dont know why she are busy .';
  const corrected=review.analyse(text).reverse().reduce((s,i)=>s.slice(0,i.offset)+i.replacement+s.slice(i.offset+i.original.length),text);
  assert.equal(corrected,"I don't know why she is busy.");
});
